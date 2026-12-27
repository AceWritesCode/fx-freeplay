import React from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Database,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import type { ImportProgressDisplay } from './importWizardLogic.ts';

export interface Mt5ImportScreenProps {
  symbol: string;
  timeframe: string;
  accountLogin: number | null;
  accountServer: string | null;
  isImporting: boolean;
  isCancelling: boolean;
  importProgress: ImportProgressDisplay | null;
  importError: { code: string; message: string } | null;
  importCancelledMessage: string | null;
  onCancelImport: () => void;
  onRetryImport: () => void;
  onBackToConfirmation: () => void;
}

/**
 * Dedicated in-canvas historical import screen sized to the central charting
 * area so the Electron title bar, top chart toolbar, left drawing toolbar,
 * right watchlist panel, and workspace footer remain visible and accessible.
 */
export const Mt5ImportScreen: React.FC<Mt5ImportScreenProps> = ({
  symbol,
  timeframe,
  accountLogin,
  accountServer,
  isImporting,
  isCancelling,
  importProgress,
  importError,
  importCancelledMessage,
  onCancelImport,
  onRetryImport,
  onBackToConfirmation,
}) => {
  const displayPercent = importProgress ? importProgress.percentage : 0;

  const statusBadge = isImporting
    ? {
        label: isCancelling ? 'Cancelling...' : 'Importing Data',
        cls: 'bg-accent/15 text-accent border-accent/30',
      }
    : importCancelledMessage
    ? {
        label: 'Cancelled',
        cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
      }
    : {
        label: 'Import Failed',
        cls: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
      };

  const activeStageLabel =
    importProgress?.stageLabel || 'Checking account information...';

  const activeStageMessage =
    importProgress?.message ||
    'Connecting to MT5 terminal and verifying account identity...';

  return (
    <div
      data-testid="standalone-import-screen"
      role="region"
      aria-label="MT5 Historical Data Import"
      className="w-full h-full min-w-0 min-h-0 bg-canvas text-txt-primary flex flex-col overflow-hidden select-none"
    >
      {/* Dedicated Scoped Header Strip (No 4-Step Wizard Chrome) */}
      <header className="px-5 py-3.5 sm:px-7 sm:py-4 border-b border-border-sub bg-surface flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-9 h-9 rounded-xl bg-accent/15 border border-accent/30 text-accent flex items-center justify-center shrink-0">
            <Database className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h1 className="text-sm sm:text-base font-bold text-txt-primary tracking-tight truncate">
              Historical Market Data Import
            </h1>
            <p className="text-[11px] sm:text-xs text-txt-muted mt-0.5 truncate">
              <span className="font-mono font-semibold text-txt-primary">{symbol}</span>
              <span> • </span>
              <span className="font-mono font-semibold text-txt-primary">{timeframe}</span>
              {accountLogin && accountServer && (
                <>
                  <span> • </span>
                  <span className="font-mono">{accountLogin}</span>
                  <span> ({accountServer})</span>
                </>
              )}
            </p>
          </div>
        </div>

        <span
          className={`px-3 py-1 rounded-full border text-[11px] font-semibold shrink-0 ${statusBadge.cls}`}
        >
          {statusBadge.label}
        </span>
      </header>

      {/* Responsive Centered Canvas Workspace */}
      <div className="flex-1 min-h-0 overflow-y-auto flex items-center justify-center p-4 sm:p-6">
        <div className="w-full max-w-xl flex flex-col gap-5">
          {/* Active Streaming Import Progress State */}
          {isImporting && (
            <section
              data-testid="import-progress-panel"
              className="bg-surface border border-border-sub rounded-2xl p-6 sm:p-7 shadow-2xl flex flex-col gap-5"
            >
              <div className="flex items-center justify-between gap-4">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-accent/15 border border-accent/30 flex items-center justify-center text-accent shrink-0">
                    <RefreshCw className="w-4 h-4 animate-spin" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-[11px] uppercase tracking-wider font-semibold text-txt-muted">
                      Current Stage
                    </div>
                    <h2 className="text-sm sm:text-base font-bold text-txt-primary truncate">
                      {activeStageLabel}
                    </h2>
                  </div>
                </div>

                <div className="text-right shrink-0">
                  <span className="font-mono text-2xl sm:text-3xl font-bold text-accent">
                    {displayPercent}%
                  </span>
                </div>
              </div>

              <div
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={displayPercent}
                aria-label={activeStageLabel}
                className="w-full h-3 rounded-full bg-canvas border border-border-sub overflow-hidden"
              >
                <div
                  className="h-full bg-accent transition-all duration-200"
                  style={{ width: `${displayPercent}%` }}
                />
              </div>

              <div className="flex items-center justify-between gap-4 text-xs text-txt-secondary bg-surface-elevated border border-border-sub rounded-xl px-4 py-3">
                <span className="truncate">{activeStageMessage}</span>
                {typeof importProgress?.elapsed_ms === 'number' && (
                  <span className="font-mono text-[11px] text-txt-muted shrink-0">
                    {(importProgress.elapsed_ms / 1000).toFixed(1)}s
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-border-sub">
                <div className="flex items-center gap-2 text-[11px] text-txt-muted">
                  <ShieldCheck className="w-4 h-4 text-accent shrink-0" />
                  <span>
                    Stage progress is reported live from verified backend checkpoints.
                  </span>
                </div>

                <button
                  type="button"
                  disabled={isCancelling}
                  onClick={onCancelImport}
                  className="px-4 py-2 rounded-xl bg-rose-600/90 hover:bg-rose-600 disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold text-xs flex items-center gap-2 transition-all cursor-pointer shrink-0"
                >
                  <XCircle className="w-4 h-4" />
                  <span>{isCancelling ? 'Cancelling...' : 'Cancel Import'}</span>
                </button>
              </div>
            </section>
          )}

          {/* Actionable MT5 / DB Import Error State */}
          {!isImporting && importError && (
            <section
              role="alert"
              className="bg-surface border border-rose-500/35 rounded-2xl p-6 sm:p-7 shadow-2xl flex flex-col gap-5"
            >
              <div className="flex items-start gap-3.5">
                <div className="w-10 h-10 rounded-xl bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400 shrink-0">
                  <AlertCircle className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-rose-300">
                    Historical Import Failed
                  </h2>
                  <p className="text-xs text-txt-secondary mt-1.5 leading-relaxed">
                    {importError.message}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-border-sub">
                <button
                  type="button"
                  onClick={onBackToConfirmation}
                  className="px-4 py-2 rounded-xl border border-border-def text-txt-secondary hover:text-txt-primary hover:bg-surface-active text-xs font-semibold flex items-center gap-2 transition-colors cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Back to Confirmation</span>
                </button>

                <button
                  type="button"
                  onClick={onRetryImport}
                  className="px-5 py-2 rounded-xl bg-accent hover:bg-accent/90 text-white shadow-lg shadow-accent/20 text-xs font-semibold flex items-center gap-2 transition-all cursor-pointer"
                >
                  <RefreshCw className="w-4 h-4" />
                  <span>Retry Import</span>
                </button>
              </div>
            </section>
          )}

          {/* Cancellation State */}
          {!isImporting && !importError && importCancelledMessage && (
            <section
              role="status"
              className="bg-surface border border-amber-500/35 rounded-2xl p-6 sm:p-7 shadow-2xl flex flex-col gap-5"
            >
              <div className="flex items-start gap-3.5">
                <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400 shrink-0">
                  <XCircle className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-amber-300">
                    Import Cancelled
                  </h2>
                  <p className="text-xs text-txt-secondary mt-1.5 leading-relaxed">
                    {importCancelledMessage}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-border-sub">
                <button
                  type="button"
                  onClick={onBackToConfirmation}
                  className="px-4 py-2 rounded-xl border border-border-def text-txt-secondary hover:text-txt-primary hover:bg-surface-active text-xs font-semibold flex items-center gap-2 transition-colors cursor-pointer"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Back to Confirmation</span>
                </button>

                <button
                  type="button"
                  onClick={onRetryImport}
                  className="px-5 py-2 rounded-xl bg-accent hover:bg-accent/90 text-white shadow-lg shadow-accent/20 text-xs font-semibold flex items-center gap-2 transition-all cursor-pointer"
                >
                  <RefreshCw className="w-4 h-4" />
                  <span>Retry Import</span>
                </button>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
};
