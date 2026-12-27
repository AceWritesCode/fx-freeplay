import type { UpdateProgressInfo, UpdateReleaseInfo } from '@v2/types/electron';
import { extractWhatsNew } from './releaseNotesParser';

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'downloaded'
  | 'error';

export interface UpdateState {
  status: UpdateStatus;
  downloadProgress: number;
  latestVersion: string | null;
  releaseDate: string | null;
  releaseNotes: string | null;
  statusMessage: string | null;
  errorMessage: string | null;
  lastCheckedAt: number | null;
  isUpdaterSupported: boolean;
}

export const INITIAL_UPDATE_STATE: UpdateState = {
  status: 'idle',
  downloadProgress: 0,
  latestVersion: null,
  releaseDate: null,
  releaseNotes: null,
  statusMessage: null,
  errorMessage: null,
  lastCheckedAt: null,
  isUpdaterSupported: typeof window !== 'undefined' && Boolean(window.updaterAPI),
};

export interface UpdateEventCallbacks {
  onStateChange: (updater: (prev: UpdateState) => UpdateState) => void;
  onReleaseNotesExtracted?: (notes: string) => void;
}

export function isNoPublishedReleaseError(message: string | null): boolean {
  if (!message) return false;
  const lower = message.toLowerCase();
  return (
    lower.includes('unable to find latest version on github') ||
    lower.includes('cannot parse releases feed')
  );
}

export function subscribeToUpdateEvents(callbacks: UpdateEventCallbacks): () => void {
  const updater = typeof window !== 'undefined' ? window.updaterAPI : undefined;
  if (!updater?.onUpdateEvent) {
    return () => {};
  }

  return updater.onUpdateEvent((eventName: string, data?: unknown) => {
    const info = (data && typeof data === 'object' ? data : null) as UpdateReleaseInfo | null;

    switch (eventName) {
      case 'checking':
        callbacks.onStateChange((prev) => ({
          ...prev,
          status: 'checking',
          statusMessage: 'Checking GitHub releases...',
          errorMessage: null,
        }));
        break;

      case 'available': {
        const notes = extractWhatsNew(info?.releaseNotes);
        callbacks.onReleaseNotesExtracted?.(notes);
        callbacks.onStateChange((prev) => ({
          ...prev,
          status: 'available',
          latestVersion: info?.version ?? prev.latestVersion,
          releaseDate: info?.releaseDate ?? prev.releaseDate,
          releaseNotes: notes,
          statusMessage: `Update available${info?.version ? `: v${info.version}` : ''}`,
          errorMessage: null,
          lastCheckedAt: Date.now(),
        }));
        break;
      }

      case 'not-available':
        callbacks.onStateChange((prev) => ({
          ...prev,
          status: 'not-available',
          latestVersion: info?.version ?? prev.latestVersion,
          statusMessage: 'You are running the latest version.',
          errorMessage: null,
          lastCheckedAt: Date.now(),
        }));
        break;

      case 'progress': {
        const progress = (data && typeof data === 'object' ? data : {}) as UpdateProgressInfo;
        const pct = Math.max(0, Math.min(100, Math.round(progress.percent || 0)));
        callbacks.onStateChange((prev) => ({
          ...prev,
          status: 'downloading',
          downloadProgress: pct,
          statusMessage: `Downloading package from GitHub (${pct}%)`,
          errorMessage: null,
        }));
        break;
      }

      case 'downloaded': {
        const notes = info?.releaseNotes ? extractWhatsNew(info.releaseNotes) : null;
        if (notes) callbacks.onReleaseNotesExtracted?.(notes);
        callbacks.onStateChange((prev) => ({
          ...prev,
          status: 'downloaded',
          downloadProgress: 100,
          latestVersion: info?.version ?? prev.latestVersion,
          releaseNotes: notes ?? prev.releaseNotes,
          statusMessage: 'Update downloaded and ready to install.',
          errorMessage: null,
        }));
        break;
      }

      case 'error': {
        const msg =
          typeof data === 'string'
            ? data
            : data && typeof data === 'object' && 'message' in data
              ? String((data as { message?: unknown }).message)
              : 'Error checking for updates';
        callbacks.onStateChange((prev) => ({
          ...prev,
          status: 'error',
          statusMessage: msg,
          errorMessage: msg,
          lastCheckedAt: Date.now(),
        }));
        break;
      }

      default:
        break;
    }
  });
}

export function triggerCheckForUpdates(): boolean {
  if (typeof window !== 'undefined' && window.updaterAPI?.checkForUpdates) {
    window.updaterAPI.checkForUpdates();
    return true;
  }
  return false;
}

export function triggerDownloadUpdate(): boolean {
  if (typeof window !== 'undefined' && window.updaterAPI?.downloadUpdate) {
    window.updaterAPI.downloadUpdate();
    return true;
  }
  return false;
}

export function triggerInstallUpdate(): boolean {
  if (typeof window !== 'undefined' && window.updaterAPI?.installUpdate) {
    window.updaterAPI.installUpdate();
    return true;
  }
  return false;
}
