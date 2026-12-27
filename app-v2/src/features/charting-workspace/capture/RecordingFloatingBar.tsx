import React, { useEffect } from 'react';
import { AlertCircle, CheckCircle2, Loader2, Pause, Play, Square, X } from 'lucide-react';
import type { VideoCoordinatorPhase, VideoRecordingTarget } from './coordinator/useVideoCoordinator';

interface RecordingFloatingBarProps {
  phase: VideoCoordinatorPhase;
  elapsedMs: number;
  target?: VideoRecordingTarget | null;
  errorMessage?: string | null;
  onPause: () => void;
  onResume: () => void;
  onStop: () => void;
  onCancel: () => void;
  onDismiss?: () => void;
}

function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function getTargetLabel(target?: VideoRecordingTarget | null): string {
  if (!target) return 'Recording';
  if (target.type === 'canvas') {
    const parts = [`Chart ${target.slotIndex + 1}`];
    if (target.symbol) parts.push(target.symbol);
    if (target.timeframe) parts.push(target.timeframe.toUpperCase());
    return parts.join(' • ');
  }
  if (target.type === 'custom') {
    return `Custom (${target.rect.width}×${target.rect.height})`;
  }
  return 'All Canvases';
}

export const RecordingFloatingBar: React.FC<RecordingFloatingBarProps> = ({
  phase,
  elapsedMs,
  target,
  errorMessage,
  onPause,
  onResume,
  onStop,
  onCancel,
  onDismiss,
}) => {
  const isLive = phase === 'recording' || phase === 'paused';
  const isPaused = phase === 'paused';

  useEffect(() => {
    if (!isLive) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [isLive, onCancel]);

  useEffect(() => {
    if ((phase !== 'completed' && phase !== 'error') || !onDismiss) return;
    const timer = setTimeout(onDismiss, 4500);
    return () => clearTimeout(timer);
  }, [phase, onDismiss]);

  if (phase === 'idle') return null;

  return (
    <div
      data-testid="video-recording-bar"
      className="fixed top-14 left-1/2 -translate-x-1/2 z-40 flex items-center gap-2.5 px-3.5 py-2 rounded-full bg-surface/95 border border-border-def shadow-2xl backdrop-blur-md select-none"
    >
      {isLive && (
        <>
          <div className="flex items-center gap-2 pr-1">
            <span
              className={`w-2.5 h-2.5 rounded-full ${
                isPaused ? 'bg-status-warning' : 'bg-status-error animate-pulse'
              }`}
            />
            <span
              className={`text-xs font-mono font-bold tabular-nums tracking-wider ${
                isPaused ? 'text-status-warning' : 'text-status-error'
              }`}
            >
              {isPaused ? 'PAUSED' : 'REC'} {formatDuration(elapsedMs)}
            </span>
          </div>

          <div className="h-4 w-px bg-border-sub" />

          <span className="text-[11px] text-txt-muted font-medium truncate max-w-[150px]">
            {getTargetLabel(target)}
          </span>

          <div className="h-4 w-px bg-border-sub" />

          <button
            type="button"
            onClick={isPaused ? onResume : onPause}
            title={isPaused ? 'Resume Recording' : 'Pause Recording'}
            className="w-7 h-7 rounded-full flex items-center justify-center bg-app-bg hover:bg-surface-hover text-txt-primary border border-border-sub cursor-pointer transition-colors"
          >
            {isPaused ? <Play className="w-3.5 h-3.5 fill-current" /> : <Pause className="w-3.5 h-3.5" />}
          </button>

          <button
            type="button"
            onClick={onStop}
            title="Stop Recording"
            className="h-7 px-3 rounded-full flex items-center gap-1.5 bg-status-error hover:opacity-90 text-white text-xs font-semibold cursor-pointer transition-opacity"
          >
            <Square className="w-3 h-3 fill-current" />
            <span>Stop</span>
          </button>

          <button
            type="button"
            onClick={onCancel}
            title="Cancel Recording (Esc)"
            aria-label="Cancel Recording"
            className="w-7 h-7 rounded-full flex items-center justify-center hover:bg-surface-hover text-txt-muted hover:text-status-error cursor-pointer transition-colors"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </>
      )}

      {phase === 'processing' && (
        <div className="flex items-center gap-2 text-xs">
          <Loader2 className="w-3.5 h-3.5 animate-spin text-accent" />
          <span className="font-semibold text-txt-primary">Processing recording...</span>
          <span className="font-mono text-txt-muted text-[11px]">
            ({formatDuration(elapsedMs)})
          </span>
        </div>
      )}

      {phase === 'completed' && (
        <div className="flex items-center gap-2 text-xs">
          <CheckCircle2 className="w-3.5 h-3.5 text-status-success shrink-0" />
          <span className="font-semibold text-txt-primary">Recording ready</span>
          {onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              className="ml-1 px-2 py-0.5 rounded-full text-[10px] font-bold text-txt-muted hover:text-txt-primary hover:bg-surface-hover border border-border-sub cursor-pointer"
            >
              Close
            </button>
          )}
        </div>
      )}

      {phase === 'error' && (
        <div className="flex items-center gap-2 text-xs">
          <AlertCircle className="w-3.5 h-3.5 text-status-error shrink-0" />
          <span
            className="font-semibold text-status-error truncate max-w-[240px]"
            title={errorMessage || 'Recording failed'}
          >
            {errorMessage || 'Recording failed'}
          </span>
          {onDismiss && (
            <button
              type="button"
              onClick={onDismiss}
              className="ml-1 px-2 py-0.5 rounded-full text-[10px] font-bold text-txt-muted hover:text-txt-primary hover:bg-surface-hover border border-border-sub cursor-pointer"
            >
              Close
            </button>
          )}
        </div>
      )}
    </div>
  );
};
