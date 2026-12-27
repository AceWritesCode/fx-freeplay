import { useCallback, useEffect, useRef, useState } from 'react';
import type { CaptureSettingsState } from '../../types/workspace';
import {
  DynamicCaptureCompositor,
  type CompositorChartEntry,
} from '../engine/dynamicCaptureCompositor';
import {
  createAllChartsResolver,
  createChartCanvasResolver,
  createElementRectResolver,
  getChartWorkspaceBounds,
  normalizeCaptureRect,
  type CaptureRectResolver,
  type DynamicCaptureRect,
} from '../engine/compositorUtils';
import { saveMediaToFolder } from '../engine/screenshotEngine';
import {
  formatVideoFilename,
  getSupportedVideoMimeType,
  revokeVideoObjectUrl,
  VideoEngine,
  type VideoEngineState,
  type VideoTargetMeta,
} from '../engine/videoEngine';

export type VideoRecordingTarget =
  | { readonly type: 'canvas'; readonly slotIndex: number; readonly symbol?: string; readonly timeframe?: string }
  | { readonly type: 'workspace' }
  | { readonly type: 'custom'; readonly rect: DynamicCaptureRect };

export type VideoCoordinatorPhase =
  | 'idle'
  | 'recording'
  | 'paused'
  | 'processing'
  | 'completed'
  | 'error';

export interface VideoPreviewResult {
  readonly blob: Blob;
  readonly url: string;
  readonly filename: string;
  readonly mimeType: string;
  readonly durationMs: number;
  readonly width: number;
  readonly height: number;
}

export interface UseVideoCoordinatorDeps {
  readonly chartAreaEl: HTMLElement | null;
  readonly chartsResolver?: () => ReadonlyArray<CompositorChartEntry>;
  readonly activeSlotIndex?: number;
  readonly activeSymbol?: string | null;
  readonly activeTimeframe?: string;
  readonly captureSettings: CaptureSettingsState;
  readonly onToast: (toast: {
    dedupeKey: string;
    severity: 'info' | 'warning' | 'error';
    title: string;
    message: string;
    autoDismissMs: number | null;
  }) => void;
}

export function useVideoCoordinator({
  chartAreaEl,
  chartsResolver,
  activeSlotIndex = 0,
  activeSymbol,
  activeTimeframe,
  captureSettings,
  onToast,
}: UseVideoCoordinatorDeps) {
  const [status, setStatus] = useState<VideoEngineState>('inactive');
  const [phase, setPhase] = useState<VideoCoordinatorPhase>('idle');
  const [elapsedMs, setElapsedMs] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [recordingTarget, setRecordingTarget] = useState<VideoRecordingTarget | null>(null);
  const [previewResult, setPreviewResult] = useState<VideoPreviewResult | null>(null);

  const compositorRef = useRef<DynamicCaptureCompositor | null>(null);
  const engineRef = useRef<VideoEngine | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const lastTickRef = useRef<number>(0);
  const targetMetaRef = useRef<VideoTargetMeta>({ type: 'workspace' });
  const chartsResolverRef = useRef(chartsResolver);
  chartsResolverRef.current = chartsResolver;

  const stopTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const cleanupResources = useCallback(() => {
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
  }, [stopTimer]);

  useEffect(() => cleanupResources, [cleanupResources]);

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

  const startRecording = useCallback(
    (explicitTarget?: VideoRecordingTarget) => {
      if (status !== 'inactive') return;
      if (!chartAreaEl) {
        onToast({
          dedupeKey: 'capture:video-no-target',
          severity: 'warning',
          title: 'Video Recording Unavailable',
          message: 'Chart viewport is not ready yet.',
          autoDismissMs: 3000,
        });
        return;
      }

      const cfg = captureSettings.videoConfig;
      const requestedFormat = cfg.format || 'webm';
      const supportedMime = getSupportedVideoMimeType(requestedFormat);
      if (requestedFormat === 'mp4' && !supportedMime) {
        const msg =
          'Native MP4 recording is not supported by your browser. Please select WebM format in settings.';
        setErrorMessage(msg);
        setPhase('error');
        onToast({
          dedupeKey: 'capture:video-mp4-unsupported',
          severity: 'error',
          title: 'MP4 Recording Unsupported',
          message: msg,
          autoDismissMs: 5000,
        });
        return;
      }

      try {
        const entries = chartsResolverRef.current?.() ?? [];
        let resolvedTarget: VideoRecordingTarget;
        if (explicitTarget) {
          resolvedTarget = explicitTarget;
        } else if (entries.length > 1) {
          resolvedTarget = { type: 'workspace' };
        } else {
          resolvedTarget = {
            type: 'canvas',
            slotIndex: activeSlotIndex,
            symbol: activeSymbol ?? undefined,
            timeframe: activeTimeframe,
          };
        }

        let resolver: CaptureRectResolver;
        if (resolvedTarget.type === 'custom') {
          const rectToUse = resolvedTarget.rect;
          targetMetaRef.current = { type: 'custom' };
          resolver = () => {
            const bounds = getChartWorkspaceBounds();
            const x = Math.max(bounds.x, Math.min(bounds.x + bounds.width, rectToUse.x));
            const y = Math.max(bounds.y, Math.min(bounds.y + bounds.height, rectToUse.y));
            const width = Math.max(2, Math.min(bounds.x + bounds.width - x, rectToUse.width));
            const height = Math.max(2, Math.min(bounds.y + bounds.height - y, rectToUse.height));
            return normalizeCaptureRect({ x, y, width, height });
          };
        } else if (resolvedTarget.type === 'workspace') {
          targetMetaRef.current = { type: 'workspace' };
          resolver =
            entries.length > 0
              ? createAllChartsResolver()
              : createElementRectResolver(() => chartAreaEl);
        } else {
          targetMetaRef.current = resolvedTarget.symbol
            ? {
                type: 'canvas',
                symbol: resolvedTarget.symbol,
                timeframe: resolvedTarget.timeframe,
              }
            : { type: 'workspace' };
          resolver =
            entries.length > 0
              ? createChartCanvasResolver(resolvedTarget.slotIndex)
              : createElementRectResolver(() => chartAreaEl);
        }

        const compositor = new DynamicCaptureCompositor(resolver, {
          fps: cfg.fps || 60,
          scale: 1,
          chartsResolver: () => chartsResolverRef.current?.() ?? [],
        });
        const stream = compositor.start();

        const engine = new VideoEngine();
        engine.start(stream, {
          fps: cfg.fps || 60,
          quality: cfg.quality || 'high',
          format: requestedFormat,
          onError: (err) => {
            cleanupResources();
            setStatus('inactive');
            setPhase('error');
            setErrorMessage(err.message);
            setElapsedMs(0);
            onToast({
              dedupeKey: 'capture:video-error',
              severity: 'error',
              title: 'Recording Error',
              message: err.message,
              autoDismissMs: 4000,
            });
          },
        });

        compositorRef.current = compositor;
        engineRef.current = engine;
        setRecordingTarget(resolvedTarget);
        setErrorMessage(null);
        setElapsedMs(0);
        setStatus('recording');
        setPhase('recording');
        startTimer();
      } catch (err) {
        cleanupResources();
        setStatus('inactive');
        const msg = err instanceof Error ? err.message : 'Could not start video recording.';
        setErrorMessage(msg);
        setPhase('error');
        onToast({
          dedupeKey: 'capture:video-start-error',
          severity: 'error',
          title: 'Video Recording Failed',
          message: msg,
          autoDismissMs: 4000,
        });
      }
    },
    [
      status,
      chartAreaEl,
      activeSlotIndex,
      activeSymbol,
      activeTimeframe,
      captureSettings.videoConfig,
      onToast,
      startTimer,
      cleanupResources,
    ]
  );

  const pauseRecording = useCallback(() => {
    if (status !== 'recording' || !engineRef.current) return;
    engineRef.current.pause();
    compositorRef.current?.pause();
    stopTimer();
    setStatus('paused');
    setPhase('paused');
  }, [status, stopTimer]);

  const resumeRecording = useCallback(() => {
    if (status !== 'paused' || !engineRef.current) return;
    engineRef.current.resume();
    compositorRef.current?.resume();
    startTimer();
    setStatus('recording');
    setPhase('recording');
  }, [status, startTimer]);

  const stopRecording = useCallback(async () => {
    if (status === 'inactive' || !engineRef.current) return;
    stopTimer();
    setPhase('processing');
    const fallbackDuration = elapsedMs;
    try {
      const result = await engineRef.current.stop();
      engineRef.current = null;
      const ext = result.mimeType.includes('mp4') ? 'mp4' : 'webm';
      const filename = formatVideoFilename(targetMetaRef.current, ext);
      const url = URL.createObjectURL(result.blob);
      setPreviewResult((prev) => {
        if (prev?.url) revokeVideoObjectUrl(prev.url);
        return {
          blob: result.blob,
          url,
          filename,
          mimeType: result.mimeType,
          durationMs: result.durationMs > 0 ? result.durationMs : fallbackDuration,
          width: result.width,
          height: result.height,
        };
      });
      setPhase('completed');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to finalize video recording.';
      setErrorMessage(msg);
      setPhase('error');
      onToast({
        dedupeKey: 'capture:video-stop-error',
        severity: 'error',
        title: 'Video Export Failed',
        message: msg,
        autoDismissMs: 4000,
      });
    } finally {
      cleanupResources();
      setStatus('inactive');
      setElapsedMs(0);
    }
  }, [status, elapsedMs, stopTimer, onToast, cleanupResources]);

  const dismissFeedback = useCallback(() => {
    setPhase((prev) => (prev === 'completed' || prev === 'error' ? 'idle' : prev));
    setErrorMessage(null);
    setRecordingTarget(null);
  }, []);

  const closePreview = useCallback(() => {
    setPreviewResult((prev) => {
      if (prev?.url) revokeVideoObjectUrl(prev.url);
      return null;
    });
  }, []);

  const downloadPreview = useCallback(async () => {
    if (!previewResult) return false;
    const saveRes = await saveMediaToFolder({
      mediaType: 'video',
      blob: previewResult.blob,
      filename: previewResult.filename,
      customDir: captureSettings.saveDirectories?.video,
    });
    if (saveRes.ok) {
      onToast({
        dedupeKey: 'capture:video-saved',
        severity: 'info',
        title: 'Video Saved',
        message: saveRes.filePath
          ? `Saved to ${saveRes.filePath}`
          : `Saved ${saveRes.filename}`,
        autoDismissMs: 3500,
      });
      return true;
    }
    onToast({
      dedupeKey: 'capture:video-save-error',
      severity: 'error',
      title: 'Video Save Failed',
      message: saveRes.error ?? 'Could not save video to folder.',
      autoDismissMs: 4000,
    });
    return false;
  }, [previewResult, captureSettings.saveDirectories?.video, onToast]);

  const cancelRecording = useCallback(() => {
    if (status === 'inactive') return;
    cleanupResources();
    setStatus('inactive');
    setPhase('idle');
    setErrorMessage(null);
    setRecordingTarget(null);
    setElapsedMs(0);
  }, [status, cleanupResources]);

  return {
    status,
    phase,
    elapsedMs,
    errorMessage,
    recordingTarget,
    previewResult,
    startRecording,
    pauseRecording,
    resumeRecording,
    stopRecording,
    cancelRecording,
    dismissFeedback,
    closePreview,
    downloadPreview,
  };
}
