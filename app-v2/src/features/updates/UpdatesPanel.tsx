import React, { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import { MarkdownContent } from '@v2/features/common/MarkdownContent';
import { isNoPublishedReleaseError } from '@v2/services/updateService';
import { useAppContext } from '@v2/shell/useAppContext';

export const UpdatesPanel: React.FC = () => {
  const {
    appVersion,
    preferences,
    releaseMetadata,
    updateState,
    updatePreferences,
    checkForUpdates,
    downloadUpdate,
    installUpdate,
  } = useAppContext();

  const [showErrorDetails, setShowErrorDetails] = useState(false);

  const isNoReleaseOnGitHub = isNoPublishedReleaseError(updateState.errorMessage);
  const releaseNotesText =
    updateState.releaseNotes ||
    releaseMetadata.pendingReleaseNotes ||
    'Performance improvements and bug fixes.';

  const lastCheckedFormatted =
    updateState.lastCheckedAt || releaseMetadata.lastCheckedAt
      ? new Date(updateState.lastCheckedAt ?? releaseMetadata.lastCheckedAt ?? 0).toLocaleString()
      : 'Not checked this session';

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold text-txt-primary mb-1">Software Updates</h2>
        <p className="text-xs text-txt-muted">
          Manage automated verification, check GitHub releases, and apply desktop updates.
        </p>
      </div>

      {/* Updater Status Card */}
      <div className="p-6 rounded-2xl border border-border-def bg-surface/40 space-y-5 overflow-hidden break-words">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 overflow-hidden">
          <div className="space-y-1.5 min-w-0 flex-1 overflow-hidden">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-sm font-semibold text-txt-primary">Desktop Client Release</span>
              <span className="px-2 py-0.5 rounded text-[11px] font-mono bg-surface-elevated border border-border-sub text-accent font-semibold">
                {updateState.latestVersion ? `v${updateState.latestVersion}` : `Current: v${appVersion}`}
              </span>
              <span className="px-2 py-0.5 rounded text-[10px] font-mono bg-surface-elevated/60 border border-border-def text-txt-muted">
                Channel: GitHub Releases
              </span>
            </div>

            <div className="text-sm text-txt-muted overflow-hidden break-words">
              {updateState.status === 'checking' && (
                <span className="flex items-center gap-1.5 text-accent">
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  <span>Checking GitHub releases...</span>
                </span>
              )}

              {updateState.status === 'available' && (
                <span className="flex items-center gap-1.5 text-status-warning font-medium">
                  <Download className="w-3.5 h-3.5" />
                  <span>
                    New version available {updateState.latestVersion ? `(v${updateState.latestVersion})` : ''}
                  </span>
                </span>
              )}

              {updateState.status === 'downloading' && (
                <span className="flex items-center gap-1.5 text-accent">
                  <Download className="w-3.5 h-3.5 animate-bounce" />
                  <span>Downloading package from GitHub ({updateState.downloadProgress}%)</span>
                </span>
              )}

              {updateState.status === 'downloaded' && (
                <span className="flex items-center gap-1.5 text-status-success font-medium">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Update ready to install. Restart application to apply.</span>
                </span>
              )}

              {updateState.status === 'not-available' && (
                <span className="flex items-center gap-1.5 text-status-success font-medium">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>You are running the latest version (v{appVersion}).</span>
                </span>
              )}

              {updateState.status === 'error' && (
                <div className="flex flex-col gap-2 w-full max-w-full overflow-hidden break-words text-sm">
                  {isNoReleaseOnGitHub ? (
                    <div className="flex items-center gap-2 text-txt-primary font-medium">
                      <CheckCircle2 className="w-4 h-4 text-status-success shrink-0" />
                      <span>You are currently on the latest version.</span>
                    </div>
                  ) : (
                    <>
                      <div className="flex items-center flex-wrap gap-x-2 gap-y-1 text-status-error">
                        <div className="flex items-center gap-1.5 shrink-0">
                          <AlertCircle className="w-4 h-4 shrink-0" />
                          <span>Failed to check for updates.</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setShowErrorDetails((prev) => !prev)}
                          className="text-xs text-accent hover:underline font-sans cursor-pointer transition-colors"
                        >
                          {showErrorDetails ? 'Hide Error Details' : 'View Error Details'}
                        </button>
                      </div>

                      {showErrorDetails && updateState.errorMessage && (
                        <div className="mt-1 p-3 rounded-xl bg-surface-elevated/90 border border-border-def text-xs font-mono text-txt-secondary break-words overflow-hidden max-w-full select-text shadow-inner">
                          <pre className="whitespace-pre-wrap break-words overflow-hidden text-[11px] font-mono leading-relaxed max-h-40 overflow-y-auto">
                            {updateState.errorMessage}
                          </pre>
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}

              {updateState.status === 'idle' && (
                <span>
                  {updateState.statusMessage || 'Click below to verify if updates are available.'}
                </span>
              )}
            </div>

            <div className="text-[11px] font-mono text-txt-muted pt-1">
              Last checked: {lastCheckedFormatted}
            </div>
          </div>

          {/* Actions */}
          <div className="flex items-center gap-2.5 shrink-0">
            {(updateState.status === 'idle' || updateState.status === 'not-available') && (
              <button
                type="button"
                onClick={() => {
                  setShowErrorDetails(false);
                  checkForUpdates();
                }}
                className="flex items-center gap-2 px-4 py-2 rounded-xl bg-surface hover:bg-surface-hover border border-border-def text-xs font-semibold text-txt-primary cursor-pointer transition-all shadow-xs"
              >
                <RefreshCw className="w-3.5 h-3.5 text-accent" />
                <span>Check for Updates</span>
              </button>
            )}

            {updateState.status === 'checking' && (
              <button
                type="button"
                disabled
                className="flex items-center gap-2 px-4 py-2 rounded-xl bg-surface/50 border border-border-def text-xs font-semibold text-txt-muted cursor-not-allowed opacity-75"
              >
                <RefreshCw className="w-3.5 h-3.5 animate-spin text-accent" />
                <span>Checking...</span>
              </button>
            )}

            {updateState.status === 'available' && (
              <button
                type="button"
                onClick={() => downloadUpdate()}
                className="flex items-center gap-2 px-4 py-2 rounded-xl bg-accent hover:bg-accent-hover text-txt-inverse text-xs font-semibold cursor-pointer transition-all shadow-md"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download Update</span>
              </button>
            )}

            {updateState.status === 'downloaded' && (
              <button
                type="button"
                onClick={() => installUpdate()}
                className="flex items-center gap-2 px-4 py-2 rounded-xl bg-status-success hover:opacity-90 text-txt-inverse text-xs font-semibold cursor-pointer transition-all shadow-md"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Restart &amp; Install</span>
              </button>
            )}

            {updateState.status === 'error' && (
              <button
                type="button"
                onClick={() => {
                  setShowErrorDetails(false);
                  checkForUpdates();
                }}
                className="flex items-center gap-2 px-4 py-2 rounded-xl bg-surface hover:bg-surface-hover border border-border-def text-xs font-semibold text-txt-primary cursor-pointer transition-all shadow-xs"
              >
                <RefreshCw className="w-3.5 h-3.5 text-accent" />
                <span>{isNoReleaseOnGitHub ? 'Check for Updates' : 'Retry Check'}</span>
              </button>
            )}
          </div>
        </div>

        {updateState.status === 'downloading' && (
          <div className="p-4 rounded-xl bg-surface-elevated/70 border border-border-def space-y-2">
            <div className="flex items-center justify-between text-xs font-mono">
              <span className="text-txt-secondary">Download Progress</span>
              <span className="text-accent font-bold">{updateState.downloadProgress}%</span>
            </div>
            <div className="w-full h-2 rounded-full bg-surface overflow-hidden border border-border-def/50">
              <div
                className="h-full bg-accent rounded-full transition-all duration-300"
                style={{ width: `${Math.max(2, updateState.downloadProgress)}%` }}
              />
            </div>
          </div>
        )}
      </div>

      {/* Automatic Update Verification Toggle */}
      <div className="divide-y divide-border-def rounded-2xl border border-border-def bg-surface/40 overflow-hidden">
        <div className="flex items-center justify-between p-5">
          <div>
            <div className="text-sm font-semibold text-txt-primary">Automatic Update Verification</div>
            <div className="text-xs text-txt-muted mt-0.5">
              Periodically check GitHub release channels for desktop updates on startup
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={preferences.autoCheckUpdates}
            onClick={() => void updatePreferences({ autoCheckUpdates: !preferences.autoCheckUpdates })}
            className={`w-10 h-6 rounded-full transition-colors relative cursor-pointer ${
              preferences.autoCheckUpdates
                ? 'bg-accent'
                : 'bg-surface-elevated border border-border-def'
            }`}
          >
            <span
              className={`block w-4 h-4 rounded-full bg-txt-inverse transition-transform ${
                preferences.autoCheckUpdates ? 'translate-x-5' : 'translate-x-1'
              }`}
            />
          </button>
        </div>
      </div>

      {/* Release Notes */}
      <div className="rounded-2xl border border-border-def bg-surface/40 p-6 space-y-4">
        <div className="flex items-center justify-between border-b border-border-def/50 pb-3">
          <div>
            <div className="flex items-center gap-2">
              <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-bold bg-accent/20 text-accent border border-accent/30">
                RELEASE NOTES
              </span>
              <span className="text-xs font-mono text-txt-muted">
                v{updateState.latestVersion || appVersion}
              </span>
            </div>
            <h3 className="text-sm font-bold text-txt-primary mt-1.5">What&apos;s New</h3>
          </div>
        </div>

        <MarkdownContent markdown={releaseNotesText} />
      </div>
    </div>
  );
};
