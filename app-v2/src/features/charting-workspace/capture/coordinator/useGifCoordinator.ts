import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DynamicCaptureCompositor,
  type CompositorChartEntry,
} from '../engine/dynamicCaptureCompositor';
import { createAllChartsResolver } from '../engine/compositorUtils';
import {
  encodeGifFromVideoBlob,
  formatGifFilename,
  type GifCropRect,
  type GifFps,
  type GifResolutionScale,
} from '../engine/gifEngine';
import { saveMediaToFolder } from '../engine/screenshotEngine';
import { VideoEngine } from '../engine/videoEngine';

export type GifCoordinatorStatus = 'idle' | 'recording' | 'paused' | 'editing';

export interface GifPreviewResult {
  readonly blob: Blob;
  readonly dataUrl: string;
  readonly filename: string;
  readonly width: number;
  readonly height: number;
  readonly frameCount: number;
}

export interface UseGifCoordinatorDeps {
  readonly chartAreaEl: HTMLElement | null;
  readonly chartsResolver?: () => ReadonlyArray<CompositorChartEntry>;
  readonly customSaveDir?: string | null;
  readonly onToast: (toast: {
    dedupeKey: string;
    severity: 'info' | 'warning' | 'error';
    title: string;
    message: string;
    autoDismissMs: number | null;
  }) => void;
}

const GIF_MAX_DURATION_MS = 60_000;

export function useGifCoordinator({
  chartAreaEl,
  chartsResolver,
  customSaveDir,
  onToast,
}: UseGifCoordinatorDeps) {
  const [status, setStatus] = useState<GifCoordinatorStatus>('idle');
  const [elapsedMs, setElapsedMs] = useState(0);
  const [recordedBlob, setRecordedBlob] = useState<Blob | null>(null);
  const [recordedDurationMs, setRecordedDurationMs] = useState(0);
  const [recordedWidth, setRecordedWidth] = useState(0);
  const [recordedHeight, setRecordedHeight] = useState(0);
  const [isEncoding, setIsEncoding] = useState(false);
  const [encodeProgress, setEncodeProgress] = useState(0);
  const [previewResult, setPreviewResult] = useState<GifPreviewResult | null>(null);

  const compositorRef = useRef<DynamicCaptureCompositor | null>(null);
  const engineRef = useRef<VideoEngine | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const autoStopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTickRef = useRef<number>(0);
  const abortControllerRef = useRef<AbortController | null>(null);
  const statusRef = useRef<GifCoordinatorStatus>(status);
  statusRef.current = status;
  const chartsResolverRef = useRef(chartsResolver);
  chartsResolverRef.current = chartsResolver;

  const clearAutoStopTimer = useCallback(() => {
    if (autoStopTimerRef.current !== null) {
      clearTimeout(autoStopTimerRef.current);
      autoStopTimerRef.current = null;
    }
  }, []);

  const stopTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const cleanupCapture = useCallback(() => {
    clearAutoStopTimer();
    stopTimer();
    if (engineRef.current) {
      try {
        engineRef.current.cancel();
      } catch {
        // Ignore during cleanup
      }
      engineRef.current = null;
    }
    if (compositorRef.current) {
      try {
        compositorRef.current.destroy();
      } catch {
        // Ignore during cleanup
      }
      compositorRef.current = null;
    }
  }, [clearAutoStopTimer, stopTimer]);

  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
      cleanupCapture();
    };
  }, [cleanupCapture]);

  const startTimer = useCallback(() => {
    stopTimer();
    lastTickRef.current = Date.now();
    timerRef.current = setInterval(() => {
      const now = Date.now();
      const delta = now - lastTickRef.current;
      lastTickRef.current = now;
      setElapsedMs((prev) => prev + delta);
    }, 250);
  }, [stopTimer]);

  const stopRecording = useCallback(async () => {
    const curStatus = statusRef.current;
    if ((curStatus !== 'recording' && curStatus !== 'paused') || !engineRef.current) return;
    clearAutoStopTimer();
    stopTimer();
    try {
      const result = await engineRef.current.stop();
      engineRef.current = null;

      let width = result.width || 1920;
      let height = result.height || 1080;
      let durationMs = result.durationMs;

      // Read intrinsic video metadata (with 600ms safety timeout, matching V1)
      const tempUrl = URL.createObjectURL(result.blob);
      try {
        const tempVideo = document.createElement('video');
        tempVideo.preload = 'metadata';
        tempVideo.src = tempUrl;

        await new Promise<void>((resolve) => {
          let settled = false;
          const onDone = () => {
            if (!settled) {
              settled = true;
              tempVideo.removeEventListener('loadedmetadata', onDone);
              tempVideo.removeEventListener('error', onDone);
              resolve();
            }
          };
          tempVideo.addEventListener('loadedmetadata', onDone);
          tempVideo.addEventListener('error', onDone);
          setTimeout(onDone, 600);
        });

        if (tempVideo.videoWidth > 0) width = tempVideo.videoWidth;
        if (tempVideo.videoHeight > 0) height = tempVideo.videoHeight;
        if (Number.isFinite(tempVideo.duration) && tempVideo.duration > 0) {
          durationMs = tempVideo.duration * 1000;
        }
      } catch {
        // Fall back to engine results
      } finally {
        URL.revokeObjectURL(tempUrl);
      }

      setRecordedBlob(result.blob);
      setRecordedWidth(width);
      setRecordedHeight(height);
      setRecordedDurationMs(Math.max(500, durationMs));
      setStatus('editing');
    } catch (err) {
      setStatus('idle');
      onToast({
        dedupeKey: 'capture:gif-stop-error',
        severity: 'error',
        title: 'GIF Capture Failed',
        message: err instanceof Error ? err.message : 'Failed to finalize GIF capture.',
        autoDismissMs: 4000,
      });
    } finally {
      cleanupCapture();
    }
  }, [clearAutoStopTimer, stopTimer, onToast, cleanupCapture]);

  const startRecording = useCallback(() => {
    if (status !== 'idle') return;
    if (!chartAreaEl) {
      onToast({
        dedupeKey: 'capture:gif-no-target',
        severity: 'warning',
        title: 'GIF Recording Unavailable',
        message: 'Chart viewport is not ready yet.',
        autoDismissMs: 3000,
      });
      return;
    }

    try {
      const compositor = new DynamicCaptureCompositor(createAllChartsResolver(), {
        fps: 30,
        scale: 1,
        chartsResolver: () => chartsResolverRef.current?.() ?? [],
      });
      const stream = compositor.start();
      const engine = new VideoEngine();
      engine.start(stream, {
        fps: 30,
        quality: 'high',
        format: 'webm',
        onError: (err) => {
          cleanupCapture();
          setStatus('idle');
          onToast({
            dedupeKey: 'capture:gif-error',
            severity: 'error',
            title: 'GIF Recording Error',
            message: err.message,
            autoDismissMs: 4000,
          });
        },
      });

      compositorRef.current = compositor;
      engineRef.current = engine;
      setElapsedMs(0);
      setStatus('recording');
      startTimer();

      clearAutoStopTimer();
      autoStopTimerRef.current = setTimeout(() => {
        autoStopTimerRef.current = null;
        void stopRecording();
      }, GIF_MAX_DURATION_MS);
    } catch (err) {
      cleanupCapture();
      setStatus('idle');
      onToast({
        dedupeKey: 'capture:gif-start-error',
        severity: 'error',
        title: 'GIF Recording Failed',
        message: err instanceof Error ? err.message : 'Could not start GIF recording.',
        autoDismissMs: 4000,
      });
    }
  }, [
    status,
    chartAreaEl,
    onToast,
    startTimer,
    clearAutoStopTimer,
    stopRecording,
    cleanupCapture,
  ]);

  const pauseRecording = useCallback(() => {
    if (status !== 'recording' || !engineRef.current) return;
    engineRef.current.pause();
    compositorRef.current?.pause();
    stopTimer();
    setStatus('paused');
  }, [status, stopTimer]);

  const resumeRecording = useCallback(() => {
    if (status !== 'paused' || !engineRef.current) return;
    engineRef.current.resume();
    compositorRef.current?.resume();
    startTimer();
    setStatus('recording');
  }, [status, startTimer]);

  const abortGifExport = useCallback(() => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setIsEncoding(false);
    setEncodeProgress(0);
  }, []);

  const cancelRecording = useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    cleanupCapture();
    setRecordedBlob(null);
    setRecordedWidth(0);
    setRecordedHeight(0);
    setIsEncoding(false);
    setEncodeProgress(0);
    setElapsedMs(0);
    setStatus('idle');
  }, [cleanupCapture]);

  const exportGif = useCallback(
    async (opts: {
      startTime: number;
      endTime: number;
      cropRect?: GifCropRect;
      fps: GifFps;
      resolutionScale: GifResolutionScale;
      loop?: boolean;
    }) => {
      if (!recordedBlob || isEncoding) return;
      const controller = new AbortController();
      abortControllerRef.current = controller;
      setIsEncoding(true);
      setEncodeProgress(0);

      try {
        const res = await encodeGifFromVideoBlob(recordedBlob, {
          startTime: opts.startTime,
          endTime: opts.endTime,
          cropRect: opts.cropRect,
          fps: opts.fps,
          resolutionScale: opts.resolutionScale,
          loop: opts.loop ?? true,
          totalDurationSeconds: recordedDurationMs / 1000,
          onProgress: (p) => setEncodeProgress(p),
          signal: controller.signal,
        });

        const filename = formatGifFilename();
        const dataUrl = URL.createObjectURL(res.blob);
        setPreviewResult((prev) => {
          if (prev?.dataUrl) URL.revokeObjectURL(prev.dataUrl);
          return {
            blob: res.blob,
            dataUrl,
            filename,
            width: res.width,
            height: res.height,
            frameCount: res.frameCount,
          };
        });
        setRecordedBlob(null);
        setStatus('idle');
      } catch (err) {
        if ((err as Error)?.name !== 'AbortError') {
          onToast({
            dedupeKey: 'capture:gif-encode-error',
            severity: 'error',
            title: 'GIF Export Failed',
            message: err instanceof Error ? err.message : 'Failed to encode GIF.',
            autoDismissMs: 4000,
          });
        }
      } finally {
        setIsEncoding(false);
        setEncodeProgress(0);
        abortControllerRef.current = null;
      }
    },
    [recordedBlob, recordedDurationMs, isEncoding, onToast]
  );

  const closePreview = useCallback(() => {
    setPreviewResult((prev) => {
      if (prev?.dataUrl) URL.revokeObjectURL(prev.dataUrl);
      return null;
    });
  }, []);

  const downloadPreview = useCallback(async () => {
    if (!previewResult) return false;
    const saveRes = await saveMediaToFolder({
      mediaType: 'gif',
      blob: previewResult.blob,
      filename: previewResult.filename,
      customDir: customSaveDir,
    });
    if (saveRes.ok) {
      onToast({
        dedupeKey: 'capture:gif-saved',
        severity: 'info',
        title: 'GIF Saved',
        message: saveRes.filePath
          ? `Saved to ${saveRes.filePath}`
          : `Saved ${saveRes.filename}`,
        autoDismissMs: 3500,
      });
      return true;
    }
    onToast({
      dedupeKey: 'capture:gif-save-error',
      severity: 'error',
      title: 'GIF Save Failed',
      message: saveRes.error ?? 'Could not save GIF to folder.',
      autoDismissMs: 4000,
    });
    return false;
  }, [previewResult, customSaveDir, onToast]);

  return {
    status,
    elapsedMs,
    recordedBlob,
    recordedDurationMs,
    recordedWidth,
    recordedHeight,
    isEncoding,
    encodeProgress,
    previewResult,
    startRecording,
    pauseRecording,
    resumeRecording,
    stopRecording,
    cancelRecording,
    abortGifExport,
    exportGif,
    closePreview,
    downloadPreview,
  };
}
