import React from 'react';
import { Info, RefreshCw, Sliders } from 'lucide-react';
import { useAppContext } from '@v2/shell/useAppContext';
import type { AppView } from '@v2/shell/types';

export const Sidebar: React.FC = () => {
  const { currentView, navigate, updateState, mt5Connection } = useAppContext();
  const isJournalEnabled = mt5Connection.connected;

  const hasUpdateBadge =
    updateState.status === 'available' ||
    updateState.status === 'downloading' ||
    updateState.status === 'downloaded';

  const openSupport = (e: React.MouseEvent) => {
    e.preventDefault();
    const url = 'https://linktr.ee/hiiimanshu';
    if (window.electronAPI?.openExternal) {
      window.electronAPI.openExternal(url);
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  const navClass = (view: AppView) =>
    `fx-nav-item ${currentView === view ? 'active' : ''}`;

  return (
    <aside className="fx-home-sidebar">
      <button
        type="button"
        onClick={() => navigate('home')}
        className="fx-sidebar-logo"
        title="FX Freeplay"
      >
        <svg viewBox="0 0 200 200" xmlns="http://www.w3.org/2000/svg" className="w-full h-full p-1">
          <defs>
            <linearGradient id="v2SbSilverGrad" x1="0%" y1="100%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#cfd8dc" />
              <stop offset="100%" stopColor="#ffffff" />
            </linearGradient>
            <linearGradient id="v2SbBlueGrad" x1="0%" y1="100%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="var(--accent-hover)" />
              <stop offset="100%" stopColor="var(--accent-primary)" />
            </linearGradient>
          </defs>
          <path fill="url(#v2SbSilverGrad)" d="M 30 110 L 30 70 L 70 30 L 170 30 L 130 70 L 70 70 Z" />
          <path fill="url(#v2SbBlueGrad)" d="M 30 170 L 30 130 L 70 90 L 140 90 L 100 130 L 70 130 Z" />
        </svg>
      </button>

      <nav className="fx-nav-top" aria-label="Primary Navigation">
        <button
          type="button"
          onClick={() => navigate('home')}
          className={navClass('home')}
          title="Home"
        >
          <svg viewBox="0 0 24 24">
            <path d="M4 11.5 12 4l8 7.5" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M6 10v9a1 1 0 0 0 1 1h4v-6h2v6h4a1 1 0 0 0 1-1v-9" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="fx-nav-label">Home</span>
        </button>

        {/* Active Charting Workspace Shell */}
        <button
          type="button"
          onClick={() => navigate('charts')}
          className={navClass('charts')}
          title="Charts"
        >
          <svg viewBox="0 0 24 24">
            <path d="M4 19V9M10 19V4M16 19v-7M22 19H2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="fx-nav-label">Charts</span>
        </button>

        {/* Future Charting & Workspace Modules — Intentionally Inactive */}

        <button
          type="button"
          disabled
          aria-disabled="true"
          className="fx-nav-item fx-nav-item-disabled"
          title="Live Charts — Vela Workspace Pending"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="fx-nav-label">Live • Coming Soon</span>
        </button>

        <button
          type="button"
          disabled={!isJournalEnabled}
          aria-disabled={!isJournalEnabled}
          onClick={() => {
            if (isJournalEnabled) navigate('journal');
          }}
          className={`${navClass('journal')} ${!isJournalEnabled ? 'opacity-45 cursor-not-allowed' : ''}`}
          title={isJournalEnabled ? 'Trade Journal' : 'Connect MT5 in Charts to unlock Trade Journal'}
        >
          <svg viewBox="0 0 24 24">
            <path d="M6 3h11a1 1 0 0 1 1 1v16l-4-2-4 2-4-2-2 1V5a2 2 0 0 1 2-2z" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M9 8h6M9 12h6" strokeLinecap="round" />
          </svg>
          <span className="fx-nav-label">Journal</span>
        </button>

        <button
          type="button"
          disabled
          aria-disabled="true"
          className="fx-nav-item fx-nav-item-disabled"
          title="Backtesting (Coming Soon)"
        >
          <svg viewBox="0 0 24 24">
            <circle cx="12" cy="12" r="8.5" />
            <path d="M12 8v4l3 2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <span className="fx-nav-label">Backtesting • Coming Soon</span>
        </button>

        <button
          type="button"
          disabled
          aria-disabled="true"
          className="fx-nav-item fx-nav-item-disabled"
          title="Research (Coming Soon)"
        >
          <svg viewBox="0 0 24 24">
            <circle cx="10.5" cy="10.5" r="6.5" />
            <path d="M20 20l-4.7-4.7" strokeLinecap="round" />
          </svg>
          <span className="fx-nav-label">Research • Coming Soon</span>
        </button>
      </nav>

      <div className="fx-sidebar-spacer" />

      <div className="fx-nav-bottom">
        <button
          type="button"
          onClick={() => navigate('updates')}
          className={navClass('updates')}
          title="Software Updates"
        >
          <RefreshCw className={`w-5 h-5 ${updateState.status === 'checking' ? 'animate-spin' : ''}`} />
          {hasUpdateBadge && (
            <span className="absolute top-2.5 right-2.5 w-2 h-2 rounded-full bg-accent ring-2 ring-surface" />
          )}
          <span className="fx-nav-label">Updates</span>
        </button>

        <button
          type="button"
          onClick={() => navigate('settings')}
          className={navClass('settings')}
          title="Settings"
        >
          <Sliders className="w-5 h-5" />
          <span className="fx-nav-label">Settings</span>
        </button>

        <button
          type="button"
          onClick={() => navigate('about')}
          className={navClass('about')}
          title="About FX Freeplay"
        >
          <Info className="w-5 h-5" />
          <span className="fx-nav-label">About</span>
        </button>

        <button
          type="button"
          onClick={openSupport}
          className="fx-nav-item"
          title="Support FX Freeplay"
        >
          <svg viewBox="0 0 24 24">
            <path
              d="M12 20s-7-4.4-9.5-8.8C.8 8 2 4.5 5.4 3.7 8 3 10.3 4.3 12 6.8c1.7-2.5 4-3.8 6.6-3.1C22 4.5 23.2 8 21.5 11.2 19 15.6 12 20 12 20z"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <span className="fx-nav-label">Support</span>
        </button>

        <button
          type="button"
          onClick={() => navigate('help')}
          className={navClass('help')}
          title="Help & Documentation"
        >
          <svg viewBox="0 0 24 24">
            <circle cx="12" cy="12" r="9" />
            <path d="M9.2 9.2a2.8 2.8 0 1 1 3.8 2.6c-1 .5-1 1.3-1 2.2" strokeLinecap="round" strokeLinejoin="round" />
            <circle cx="12" cy="17.2" r="0.6" fill="currentColor" stroke="none" />
          </svg>
          <span className="fx-nav-label">Help</span>
        </button>
      </div>

      <div className="fx-explore-text">EXPLORE&nbsp;&nbsp;ANALYZE&nbsp;&nbsp;IMPROVE</div>
    </aside>
  );
};
