import React, { useEffect, useState } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Circle, Loader2, Power } from 'lucide-react';
import type { ShutdownProgressPayload, ShutdownStageItem } from '../../types/electron';

const DEFAULT_STAGES: ShutdownStageItem[] = [
  { id: 'saving_state', label: 'Saving preferences and workspace state', status: 'pending', detail: null },
  { id: 'cancelling_ops', label: 'Cancelling active operations', status: 'pending', detail: null },
  { id: 'terminating_processes', label: 'Shutting down Python processes', status: 'pending', detail: null },
  { id: 'checkpointing_db', label: 'Closing database connections and checkpointing WAL', status: 'pending', detail: null },
];

export const ShutdownOverlay: React.FC = () => {
  const [progress, setProgress] = useState<ShutdownProgressPayload>({
    active: false,
    state: 'READY',
    stages: DEFAULT_STAGES,
    currentStageId: 'saving_state',
    error: null,
    canForceQuit: false,
  });

  useEffect(() => {
    const api = window.lifecycleAPI;
    if (!api) return;

    // Listen for shutdown progress updates from main process
    const unsubscribeProgress = api.onShutdownProgress?.((payload) => {
      setProgress(payload);
    });

    // Handle state persistence request from main process
    const unsubscribePersistence = api.onShutdownRequestPersistence?.(async () => {
      try {
        // Flush any pending localStorage state
        if (typeof window !== 'undefined' && window.localStorage) {
          window.localStorage.setItem('fx_v2_last_shutdown', String(Date.now()));
        }
      } catch (err) {
        throw new Error(
          `LocalStorage persistence failed: ${err instanceof Error ? err.message : String(err)}`,
          { cause: err }
        );
      }
    });

    return () => {
      unsubscribeProgress?.();
      unsubscribePersistence?.();
    };
  }, []);

  if (!progress.active) {
    return null;
  }

  const renderStatusIcon = (status: ShutdownStageItem['status']) => {
    switch (status) {
      case 'completed':
        return <CheckCircle2 className="w-4 h-4 text-status-success shrink-0" />;
      case 'running':
        return <Loader2 className="w-4 h-4 text-accent animate-spin shrink-0" />;
      case 'warning':
        return <AlertTriangle className="w-4 h-4 text-status-warning shrink-0" />;
      case 'error':
        return <AlertCircle className="w-4 h-4 text-status-error shrink-0" />;
      case 'pending':
      default:
        return <Circle className="w-4 h-4 text-txt-muted/50 shrink-0" />;
    }
  };

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="shutdown-title"
      aria-describedby="shutdown-desc"
      data-testid="shutdown-overlay"
      className="fixed inset-0 z-[99999] flex items-center justify-center backdrop-blur-xl select-none p-6"
    >
      <div className="w-full max-w-md bg-surface border border-border-def rounded-2xl p-7 shadow-2xl flex flex-col gap-6 text-left">
        {/* Header with App Logo */}
        <div className="flex items-center gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-accent/15 border border-accent/30 flex items-center justify-center text-accent shadow-[0_0_15px_rgba(99,102,241,0.25)] shrink-0">
            <svg
              className="w-5 h-5 text-accent"
              viewBox="0 0 200 200"
              xmlns="http://www.w3.org/2000/svg"
            >
              <path fill="var(--text-muted, #787b86)" d="M 30 110 L 30 70 L 70 30 L 170 30 L 130 70 L 70 70 Z" />
              <path fill="currentColor" d="M 30 170 L 30 130 L 70 90 L 140 90 L 100 130 L 70 130 Z" />
            </svg>
          </div>
          <div>
            <h2 id="shutdown-title" className="text-base font-bold text-txt-primary tracking-tight">
              FX Freeplay is closing
            </h2>
            <p id="shutdown-desc" className="text-xs text-txt-secondary mt-0.5">
              Please wait while operations and databases are safely finalized.
            </p>
          </div>
        </div>

        {/* Sequential Task Stages */}
        <div className="flex flex-col gap-2.5 bg-surface-elevated border border-border-sub rounded-xl p-4">
          {progress.stages.map((stage) => {
            const isRunning = stage.status === 'running';
            const isCompleted = stage.status === 'completed';
            const isWarning = stage.status === 'warning';
            const isError = stage.status === 'error';

            return (
              <div key={stage.id} className="flex flex-col gap-1">
                <div
                  className={`flex items-center gap-2.5 text-xs transition-colors ${
                    isRunning
                      ? 'text-txt-primary font-medium'
                      : isCompleted
                        ? 'text-txt-secondary'
                        : isWarning
                          ? 'text-status-warning font-medium'
                          : isError
                            ? 'text-status-error font-medium'
                            : 'text-txt-muted'
                  }`}
                >
                  {renderStatusIcon(stage.status)}
                  <span className="flex-1">{stage.label}</span>
                </div>
                {stage.detail && isWarning && (
                  <p className="text-[11px] text-status-warning/90 pl-6.5 leading-snug">
                    {stage.detail}
                  </p>
                )}
                {stage.detail && isError && (
                  <p className="text-[11px] text-status-error/90 pl-6.5 leading-snug">
                    {stage.detail}
                  </p>
                )}
              </div>
            );
          })}
        </div>

        {/* Error / Warning Alert Banner */}
        {progress.error && (
          <div className="bg-status-error/10 border border-status-error/30 rounded-xl p-3 flex items-start gap-2.5 text-xs text-status-error">
            <AlertCircle className="w-4 h-4 text-status-error shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">Shutdown Notice</p>
              <p className="text-[11px] text-status-error/80 mt-0.5">{progress.error}</p>
            </div>
          </div>
        )}

        {/* Footer / Force Quit Option if Stalled or Failed */}
        {progress.canForceQuit && (
          <div className="flex items-center justify-between pt-1 border-t border-border-sub">
            <span className="text-[11px] text-txt-secondary">
              Operations finalized with warnings.
            </span>
            <button
              type="button"
              onClick={() => window.lifecycleAPI?.forceQuit?.()}
              className="px-3 py-1.5 rounded-lg bg-rose-600/80 hover:bg-rose-500 text-white text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <Power className="w-3.5 h-3.5" />
              <span>Force Close</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
