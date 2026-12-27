import React from 'react';
import { useAppContext } from '@v2/shell/useAppContext';
import { Sidebar } from '@v2/shell/components/Sidebar';
import { getPlannedWorkspace } from '@v2/workspace-boundary/registry';
import './home.css';

export const HomePage: React.FC = () => {
  const { appVersion, updateState, startupRestoration, mt5Connection, navigate } = useAppContext();
  const isJournalEnabled = mt5Connection.connected;
  const velaWorkspace = getPlannedWorkspace('vela');
  const restoredHandoff = startupRestoration.status === 'restored' ? startupRestoration.result?.handoff : null;
  const chartCardStatusText =
    startupRestoration.status === 'restoring'
      ? 'Restoring saved SQLite chart...'
      : restoredHandoff
      ? `Ready: ${restoredHandoff.symbol} • ${restoredHandoff.timeframe} (${restoredHandoff.bar_count.toLocaleString()} candles)`
      : startupRestoration.status === 'error'
      ? 'Workspace restore issue — open Charts to retry'
      : 'Local SQLite workspace ready';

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
    <div className="fx-home-container">
      {/* Background SVG line pattern */}
      <div className="fx-home-bg-pattern">
        <svg viewBox="0 0 1440 500" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">
          <polyline
            points="0,420 120,340 260,400 380,260 520,340 660,200 800,300 940,180 1080,260 1220,140 1360,220 1440,170"
            fill="none"
            stroke="var(--accent-primary)"
            strokeWidth="1"
            opacity="0.18"
          />
          <polyline
            points="0,470 140,410 300,450 460,360 620,420 780,320 940,390 1100,300 1260,360 1440,300"
            fill="none"
            stroke="var(--accent-primary)"
            strokeWidth="1"
            opacity="0.12"
          />
          <polyline
            points="0,500 160,470 340,495 520,440 700,480 880,420 1060,470 1240,410 1440,450"
            fill="none"
            stroke="var(--accent-primary)"
            strokeWidth="1"
            opacity="0.08"
          />
        </svg>
      </div>

      <div className="fx-home-shell">
        <Sidebar />

        <main className="fx-home-main">
          {/* Header */}
          <header className="fx-home-header">
            <div>
              <h1>FX Freeplay</h1>
              <p className="subtitle">Analyze markets. Test ideas. Build an edge.</p>
            </div>
            <div className="flex flex-col items-end gap-2 shrink-0">
              <div className="fx-watermark">DISCIPLINE&nbsp;THROUGH&nbsp;RESEARCH</div>

              {updateState.status === 'available' && (
                <button
                  type="button"
                  onClick={() => navigate('updates')}
                  className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-accent hover:bg-accent-hover text-txt-inverse text-xs font-semibold shadow-md transition-all cursor-pointer"
                  title="View available update"
                >
                  <span className="w-2 h-2 rounded-full bg-txt-inverse" />
                  <span>
                    Update Available{updateState.latestVersion ? ` (v${updateState.latestVersion})` : ''}
                  </span>
                </button>
              )}

              {updateState.status === 'downloading' && (
                <button
                  type="button"
                  onClick={() => navigate('updates')}
                  className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-surface-elevated/95 border border-border-def text-txt-secondary text-xs font-semibold shadow-md cursor-pointer"
                >
                  <span className="w-2 h-2 rounded-full bg-accent animate-pulse" />
                  <span>Downloading {updateState.downloadProgress}%</span>
                </button>
              )}

              {updateState.status === 'downloaded' && (
                <button
                  type="button"
                  onClick={() => navigate('updates')}
                  className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-status-success text-txt-inverse text-xs font-semibold shadow-md cursor-pointer"
                >
                  <span className="w-2 h-2 rounded-full bg-txt-inverse" />
                  <span>Update Ready — Open Updates</span>
                </button>
              )}
            </div>
          </header>

          {/* Primary Content Grid */}
          <section className="fx-content-grid">
            {/* Charts Card — Active Workspace Shell Entry Point */}
            <div
              className="fx-card fx-charts-card"
              onClick={() => navigate('charts')}
            >
              <div className="fx-charts-top">
                <div>
                  <div className="fx-eyebrow">CORE EXECUTION</div>
                  <div className="fx-charts-title">Charts</div>
                </div>
                <span className="fx-badge fx-badge-ready">WORKSPACE SHELL</span>
              </div>

              <p className="fx-charts-desc">
                Multi-timeframe charting workspace featuring layouts, drawing toolbars, panels, and local CSV import preparation.
              </p>

              <div className="fx-chart-wrap" style={{ opacity: 1 }}>
                <div className="fx-chart-svg-container" style={{ position: 'relative', width: '100%', flex: 1, minHeight: 0 }}>
                  <svg viewBox="0 0 600 160" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg" style={{ width: '100%', height: '100%', display: 'block' }}>
                    <defs>
                      <linearGradient id="v2CleanLineFill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="var(--accent-primary)" stopOpacity="0.18" />
                        <stop offset="85%" stopColor="var(--accent-primary)" stopOpacity="0.02" />
                        <stop offset="100%" stopColor="var(--accent-primary)" stopOpacity="0" />
                      </linearGradient>
                    </defs>

                    <path
                      d="M 24 100 L 40 114 L 62 86 L 85 78 L 108 77 L 128 88 L 148 72 L 168 106 L 188 90 L 208 92 L 226 124 L 244 102 L 262 118 L 280 114 L 298 88 L 316 84 L 334 134 L 352 116 L 370 116 L 388 66 L 404 76 L 420 74 L 436 75 L 452 94 L 468 82 L 484 74 L 500 73 L 514 26 L 528 60 L 542 27 L 556 58 L 570 24 L 570 156 L 24 156 Z"
                      fill="url(#v2CleanLineFill)"
                    />

                    <path
                      d="M 24 100 L 40 114 L 62 86 L 85 78 L 108 77 L 128 88 L 148 72 L 168 106 L 188 90 L 208 92 L 226 124 L 244 102 L 262 118 L 280 114 L 298 88 L 316 84 L 334 134 L 352 116 L 370 116 L 388 66 L 404 76 L 420 74 L 436 75 L 452 94 L 468 82 L 484 74 L 500 73 L 514 26 L 528 60 L 542 27 L 556 58 L 570 24"
                      fill="none"
                      stroke="var(--accent-primary)"
                      strokeWidth="1.6"
                      strokeLinejoin="round"
                      strokeLinecap="round"
                      vectorEffect="non-scaling-stroke"
                    />
                  </svg>

                  <div
                    style={{
                      position: 'absolute',
                      left: '95%',
                      top: '15%',
                      width: '8px',
                      height: '8px',
                      borderRadius: '50%',
                      backgroundColor: 'var(--accent-hover)',
                      transform: 'translate(-50%, -50%)',
                      boxShadow: '0 0 8px 1px var(--accent-primary)',
                      pointerEvents: 'none',
                    }}
                  />
                </div>

                <div className="fx-timeline-labels">
                  <span>Jan</span>
                  <span>Feb</span>
                  <span>Mar</span>
                  <span>Apr</span>
                  <span>May</span>
                </div>
              </div>

              <div className="fx-charts-footer">
                <span className="text-[11px] font-mono text-txt-muted">
                  {chartCardStatusText}
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    navigate('charts');
                  }}
                  className="fx-btn-primary"
                >
                  Enter Charts &rarr;
                </button>
              </div>
            </div>

            {/* Secondary Tool Cards */}
            <div className="fx-secondary-col">
              <div
                className={`fx-card fx-tool-card ${isJournalEnabled ? 'cursor-pointer' : 'opacity-65 cursor-not-allowed'}`}
                onClick={() => {
                  if (isJournalEnabled) navigate('journal');
                }}
                aria-disabled={!isJournalEnabled}
                title={isJournalEnabled ? 'Open Trade Journal' : 'Connect MT5 in Charts to unlock Trade Journal'}
              >
                <div className="fx-tool-top">
                  <div className="fx-tool-icon">
                    <svg viewBox="0 0 24 24">
                      <path d="M6 3h11a1 1 0 0 1 1 1v16l-4-2-4 2-4-2-2 1V5a2 2 0 0 1 2-2z" strokeLinecap="round" strokeLinejoin="round" />
                      <path d="M9 8h6M9 12h6" strokeLinecap="round" />
                    </svg>
                  </div>
                  <div className="fx-tool-title-wrap">
                    <div className="fx-tool-title">Journal</div>
                  </div>
                  <span className={`fx-badge ${isJournalEnabled ? 'fx-badge-ready' : ''}`}>
                    {isJournalEnabled ? 'READY' : 'MT5 REQUIRED'}
                  </span>
                </div>
                <p className="fx-tool-desc">
                  {isJournalEnabled
                    ? 'Log trades, tag setups, and review outcomes against your plan.'
                    : 'Connect an MT5 terminal in Charts to unlock your Trade Journal.'}
                </p>
                <p className="fx-tool-quote">&ldquo;What gets recorded gets improved.&rdquo;</p>
              </div>

              <div className="fx-card fx-card-inactive fx-tool-card" aria-disabled="true">
                <div className="fx-tool-top">
                  <div className="fx-tool-icon">
                    <svg viewBox="0 0 24 24">
                      <circle cx="12" cy="12" r="8.5" />
                      <path d="M12 8v4l3 2" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  </div>
                  <div className="fx-tool-title-wrap">
                    <div className="fx-tool-title">Backtesting</div>
                  </div>
                  <span className="fx-badge fx-badge-soon">COMING SOON</span>
                </div>
                <p className="fx-tool-desc">Run strategies against historical data before risking real capital.</p>
                <p className="fx-tool-quote">&ldquo;Trust, but verify — on ten years of candles.&rdquo;</p>
              </div>

              <div className="fx-card fx-card-inactive fx-tool-card" aria-disabled="true">
                <div className="fx-tool-top">
                  <div className="fx-tool-icon">
                    <svg viewBox="0 0 24 24">
                      <circle cx="10.5" cy="10.5" r="6.5" />
                      <path d="M20 20l-4.7-4.7" strokeLinecap="round" />
                    </svg>
                  </div>
                  <div className="fx-tool-title-wrap">
                    <div className="fx-tool-title">Research</div>
                  </div>
                  <span className="fx-badge fx-badge-soon">COMING SOON</span>
                </div>
                <p className="fx-tool-desc">Dig into macro data, correlations, and market structure notes.</p>
                <p className="fx-tool-quote">&ldquo;The edge is in the reading no one else finishes.&rdquo;</p>
              </div>
            </div>
          </section>

          {/* Bottom Row */}
          <section className="fx-bottom-row">
            {/* Live Charts (Vela Workspace Boundary — Deliberately Inactive) */}
            <div
              className="fx-card fx-card-inactive fx-panel fx-live-mode-panel"
              aria-disabled="true"
            >
              <div>
                <div className="flex items-center justify-between gap-2">
                  <div className="fx-eyebrow text-[10px] tracking-[0.16em]">REAL-TIME ENVIRONMENT</div>
                  <span className="fx-badge fx-badge-soon text-[10px] py-0.5 px-2">
                    {velaWorkspace?.badgeLabel ?? 'COMING SOON'}
                  </span>
                </div>
                <div className="fx-live-title-row">
                  <div className="fx-live-title">{velaWorkspace?.name ?? 'Live Charts'}</div>
                  <div className="fx-live-subtitle">{velaWorkspace?.subtitle ?? 'Vela WebGL2 Engine & Replay'}</div>
                </div>
                <p className="fx-live-desc">
                  {velaWorkspace?.description ??
                    'High-performance WebGL2 trading environment powered by LuxAlgo/Vela.'}
                </p>
              </div>

              <div className="fx-live-features">
                <div className="fx-live-feature-item">
                  <span className="fx-live-dot" />
                  <span>Real-time MT5 bridge &amp; offline bars</span>
                </div>
                <div className="fx-live-feature-item">
                  <span className="fx-live-dot" />
                  <span>Native multi-chart synchronization</span>
                </div>
                <div className="fx-live-feature-item">
                  <span className="fx-live-dot" />
                  <span>76+ built-in drawing tools</span>
                </div>
                <div className="fx-live-feature-item">
                  <span className="fx-live-dot" />
                  <span>Native bar replay &amp; timeline scrubbing</span>
                </div>
              </div>

              <div className="mt-2 pt-2 border-t border-border-def/50 flex items-center justify-between">
                <span className="text-[11px] font-mono text-txt-muted">Vela workspace boundary ready</span>
                <span className="text-[11px] font-mono text-txt-muted">Inactive</span>
              </div>
            </div>

            {/* Quote Panel */}
            <div className="fx-card fx-panel fx-quote-panel">
              <div className="fx-quote-mark">&ldquo;</div>
              <p className="fx-quote-text">A focused mind sees opportunities everywhere.</p>
            </div>

            {/* Support Panel */}
            <div className="fx-card fx-panel fx-support-panel">
              <div className="fx-panel-title">SUPPORT DEVELOPMENT</div>
              <p>FX Freeplay is built independently. If it&apos;s earned a place in your routine, consider backing what comes next.</p>
              <button type="button" className="fx-btn-ghost" onClick={openSupport}>
                Support FX Freeplay
              </button>
            </div>
          </section>
        </main>
      </div>

      {/* Footer */}
      <footer className="fx-home-footer">
        <span>v{appVersion} &bull; Platform Architect &bull; FX Freeplay Desktop</span>
        <span>EXPLORE &bull; ANALYZE &bull; IMPROVE</span>
      </footer>
    </div>
  );
};
