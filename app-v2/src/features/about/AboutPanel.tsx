import React from 'react';
import { useAppContext } from '@v2/shell/useAppContext';
import { V2_UI_DB_NAME, V2_UI_DB_VERSION } from '@v2/persistence/schema';

export const AboutPanel: React.FC = () => {
  const { appVersion, appMetadata, preferences, persistenceAvailable } = useAppContext();

  const openSupport = (e: React.MouseEvent) => {
    e.preventDefault();
    const url = 'https://linktr.ee/hiiimanshu';
    if (window.electronAPI?.openExternal) {
      window.electronAPI.openExternal(url);
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold text-txt-primary mb-1">About FX Freeplay Desktop</h2>
        <p className="text-xs text-txt-muted">
          Clean V2 desktop shell and trading research environment.
        </p>
      </div>

      <div className="rounded-2xl border border-border-def bg-surface/40 p-6 space-y-4">
        <div className="flex items-center justify-between py-2 border-b border-border-def/50">
          <span className="text-xs text-txt-muted">Client Build</span>
          <span className="text-xs font-mono text-txt-primary">v{appVersion} (V2 Clean Shell)</span>
        </div>

        <div className="flex items-center justify-between py-2 border-b border-border-def/50">
          <span className="text-xs text-txt-muted">Theme System</span>
          <span className="text-xs font-mono text-txt-primary">
            Semantic Tokens (active: {preferences.themeMode})
          </span>
        </div>

        <div className="flex items-center justify-between py-2 border-b border-border-def/50">
          <span className="text-xs text-txt-muted">UI Persistence</span>
          <span className="text-xs font-mono text-txt-primary">
            {persistenceAvailable
              ? `IndexedDB (${V2_UI_DB_NAME} v${V2_UI_DB_VERSION})`
              : 'In-memory fallback'}
          </span>
        </div>

        <div className="flex items-center justify-between py-2 border-b border-border-def/50">
          <span className="text-xs text-txt-muted">Runtime Platform</span>
          <span className="text-xs font-mono text-txt-primary">
            {appMetadata
              ? `${appMetadata.platform} (${appMetadata.arch}) • Electron ${appMetadata.electronVersion}`
              : 'Desktop / Web Preview'}
          </span>
        </div>

        <div className="flex items-center justify-between py-2 border-b border-border-def/50">
          <span className="text-xs text-txt-muted">Design Philosophy</span>
          <span className="text-xs text-accent font-semibold">High-Precision Trading Research</span>
        </div>

        <div className="flex items-center justify-between py-2">
          <span className="text-xs text-txt-muted">Support Development</span>
          <button
            type="button"
            onClick={openSupport}
            className="text-xs text-accent font-semibold hover:underline cursor-pointer"
          >
            Support FX Freeplay
          </button>
        </div>
      </div>
    </div>
  );
};
