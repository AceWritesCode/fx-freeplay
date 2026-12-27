import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronRight,
  Copy,
  Download,
  FileCode,
  FolderTree,
  HelpCircle,
  Maximize2,
  Sliders,
  X,
} from 'lucide-react';
import { useAppContext } from '@v2/shell/useAppContext';
import step1Gif from '@v2/assets/tutorials/step1-copy-script.gif';
import step2Gif from '@v2/assets/tutorials/step2-open-data-folder.gif';
import step3Gif from '@v2/assets/tutorials/step3-paste-script.gif';
import step4Gif from '@v2/assets/tutorials/step4-refresh-navigator.gif';
import step5Gif from '@v2/assets/tutorials/step5-add-symbol-watchlist.gif';
import step6Gif from '@v2/assets/tutorials/step6-apply-script-settings.gif';
import step7Gif from '@v2/assets/tutorials/step7-import-data.gif';

type HelpSectionId =
  | 'overview'
  | 'installation'
  | 'permissions'
  | 'inputs'
  | 'folder-structure'
  | 'replay-accuracy';

interface HelpGifViewerProps {
  src: string;
  alt: string;
  title?: string;
  badge?: string;
  onExpand: (src: string, title: string) => void;
}

const HelpGifViewer: React.FC<HelpGifViewerProps> = ({
  src,
  alt,
  title,
  badge,
  onExpand,
}) => {
  const displayTitle = title || alt;

  return (
    <div
      onClick={() => onExpand(src, displayTitle)}
      className="group relative rounded-xl overflow-hidden border border-border-def bg-black shadow-md cursor-pointer transition-all hover:border-accent/60 flex flex-col"
      title="Click to expand fullscreen"
    >
      {(title || badge) && (
        <div className="px-3.5 py-2 border-b border-border-def/60 bg-surface/90 flex items-center justify-between text-[11px] font-mono text-txt-muted select-none">
          <span className="flex items-center gap-1.5 text-txt-secondary font-medium truncate">
            <span className="w-2 h-2 rounded-full bg-accent shrink-0" />
            <span className="truncate">{displayTitle}</span>
          </span>
          {badge && (
            <span className="shrink-0 text-txt-muted ml-2 font-mono text-[10px] uppercase">
              {badge}
            </span>
          )}
        </div>
      )}

      <div className="relative w-full overflow-hidden bg-black flex items-center justify-center">
        <img
          src={src}
          alt={alt}
          className="w-full h-auto block object-cover transition-transform duration-300 group-hover:scale-[1.01]"
        />

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onExpand(src, displayTitle);
          }}
          className="absolute top-2.5 right-2.5 flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-black/75 hover:bg-black/95 text-white/90 hover:text-white border border-white/20 backdrop-blur-md shadow-lg transition-all opacity-85 group-hover:opacity-100 group-hover:scale-105 cursor-pointer"
          aria-label="Expand in fullscreen"
        >
          <Maximize2 className="w-3.5 h-3.5 text-accent" />
          <span className="text-[10px] font-mono font-semibold uppercase tracking-wider">
            Expand
          </span>
        </button>
      </div>
    </div>
  );
};

export const HelpPage: React.FC = () => {
  const { navigate } = useAppContext();
  const [activeSection, setActiveSection] = useState<HelpSectionId>('overview');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [expandedGif, setExpandedGif] = useState<{ src: string; title: string } | null>(null);

  useEffect(() => {
    if (!expandedGif) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExpandedGif(null);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [expandedGif]);

  const copyToClipboard = (text: string, key: string) => {
    void navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  const navItems: Array<{
    id: HelpSectionId;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    { id: 'overview', label: 'Overview & Script', icon: HelpCircle },
    { id: 'installation', label: 'MT5 Installation', icon: Download },
    { id: 'permissions', label: 'DLL Permissions (Crucial)', icon: AlertTriangle },
    { id: 'inputs', label: 'Script Inputs & Modes', icon: Sliders },
    { id: 'folder-structure', label: 'Data Folder Format', icon: FolderTree },
    { id: 'replay-accuracy', label: 'Closed Candles Guarantee', icon: CheckCircle2 },
  ];

  const currentStepIndex = navItems.findIndex((item) => item.id === activeSection);
  const nextStep = currentStepIndex < navItems.length - 1 ? navItems[currentStepIndex + 1] : null;

  return (
    <div className="flex flex-col h-full w-full bg-app-bg text-txt-primary select-none overflow-hidden font-sans">
      <header className="flex items-center justify-between px-8 py-4 border-b border-border-def bg-surface/80 backdrop-blur-md shrink-0">
        <div className="flex items-center gap-4">
          <button
            type="button"
            onClick={() => navigate('home')}
            className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-surface hover:bg-surface-hover border border-border-def text-xs font-semibold text-txt-secondary hover:text-txt-primary transition-all cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4 text-accent" />
            <span>Home</span>
          </button>
          <div className="h-4 w-px bg-border-def" />
          <div className="flex items-center gap-2">
            <HelpCircle className="w-4 h-4 text-accent" />
            <h1 className="text-xs font-bold uppercase tracking-wider text-txt-primary">
              Help &amp; Documentation
            </h1>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span className="w-2 h-2 rounded-full bg-accent animate-pulse" />
          <span className="text-xs font-mono text-txt-muted">MT5 EXPORTER GUIDE</span>
        </div>
      </header>

      <div className="flex flex-1 min-h-0">
        <aside className="w-72 border-r border-border-def p-6 flex flex-col gap-1.5 shrink-0 bg-surface/30">
          <div className="text-[10px] font-bold uppercase tracking-widest text-txt-muted mb-3 px-3 font-mono">
            Table of Contents
          </div>

          {navItems.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setActiveSection(id)}
              className={`flex items-center justify-between px-3.5 py-2.5 rounded-xl text-xs font-semibold transition-all cursor-pointer text-left ${
                activeSection === id
                  ? 'bg-accent-muted text-txt-primary border border-accent/40 shadow-xs'
                  : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
              }`}
            >
              <div className="flex items-center gap-3">
                <Icon
                  className={`w-4 h-4 shrink-0 ${
                    activeSection === id
                      ? 'text-accent'
                      : id === 'permissions'
                        ? 'text-amber-500/80'
                        : 'text-txt-muted'
                  }`}
                />
                <span className="truncate">{label}</span>
              </div>
              {activeSection === id && <ChevronRight className="w-3.5 h-3.5 text-accent shrink-0" />}
            </button>
          ))}

          <div className="mt-auto p-4 rounded-xl bg-surface/60 border border-border-def text-xs text-txt-muted leading-relaxed">
            <div className="flex items-center gap-1.5 text-txt-secondary font-semibold mb-1">
              <FileCode className="w-4 h-4 text-accent" />
              <span>Included Script</span>
            </div>
            <code className="text-[11px] font-mono text-accent block mt-1 break-all bg-surface-elevated px-2 py-1 rounded border border-border-sub">
              Candlesticks_Data_Export.ex5
            </code>
            <p className="mt-2 text-[11px]">
              Shipped in the repository root for historical data exports from MetaTrader 5.
            </p>
          </div>
        </aside>

        <main className="flex-1 overflow-y-auto p-8 lg:p-10 max-w-6xl w-full space-y-8">
          {activeSection === 'overview' && (
            <section className="space-y-6">
              <div>
                <div className="text-xs font-mono font-semibold text-accent uppercase tracking-wider mb-1">
                  Getting Historical Data
                </div>
                <h2 className="text-2xl font-bold text-txt-primary">
                  Exporting Data Using the MetaTrader 5 Script
                </h2>
                <p className="text-sm text-txt-muted mt-2 leading-relaxed max-w-3xl">
                  FX Freeplay is an offline-first charting and bar-replay platform that runs locally.
                  Use the included MetaTrader 5 exporter script to export multi-timeframe OHLCV datasets.
                </p>
              </div>

              <div className="p-6 rounded-2xl border border-border-def bg-surface/40 flex flex-col md:flex-row items-stretch gap-6">
                <div className="flex-1 space-y-4 flex flex-col justify-center">
                  <div className="space-y-1.5">
                    <h3 className="text-base font-bold text-txt-primary flex items-center gap-2">
                      <FileCode className="w-5 h-5 text-accent" />
                      <span>Script Location in Repository</span>
                    </h3>
                    <p className="text-xs text-txt-muted leading-relaxed">
                      Copy the compiled MQL5 script from the project root into your MetaTrader 5 terminal directory.
                    </p>
                  </div>

                  <div className="flex items-center justify-between p-3 rounded-xl bg-surface-elevated border border-border-sub font-mono text-xs text-txt-primary">
                    <span className="font-semibold text-accent">Candlesticks_Data_Export.ex5</span>
                    <button
                      type="button"
                      onClick={() => copyToClipboard('Candlesticks_Data_Export.ex5', 'scriptName')}
                      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface hover:bg-surface-hover border border-border-def text-[11px] font-sans font-medium text-txt-secondary cursor-pointer transition-colors"
                    >
                      {copiedKey === 'scriptName' ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-status-success" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3.5 h-3.5" />
                          <span>Copy Name</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>

                <div className="flex-1 min-w-[340px] max-w-xl">
                  <HelpGifViewer
                    src={step1Gif}
                    alt="Copy script from project root"
                    title="Visual Guide: Copying Script from Project Root"
                    badge="Step 1"
                    onExpand={(src, title) => setExpandedGif({ src, title })}
                  />
                </div>
              </div>

              {nextStep && (
                <div className="flex items-center justify-between pt-4 border-t border-border-def/60">
                  <div className="text-xs text-txt-muted font-mono">Step 1 of 6: Overview &amp; Script</div>
                  <button
                    type="button"
                    onClick={() => setActiveSection(nextStep.id)}
                    className="flex items-center gap-2 px-4 py-2 rounded-xl bg-accent hover:bg-accent-hover text-txt-inverse text-xs font-semibold cursor-pointer transition-all shadow-sm"
                  >
                    <span>Next: {nextStep.label}</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              )}
            </section>
          )}

          {activeSection === 'installation' && (
            <section className="space-y-6">
              <div>
                <div className="text-xs font-mono font-semibold text-accent uppercase tracking-wider mb-1">
                  Setup Instructions
                </div>
                <h2 className="text-2xl font-bold text-txt-primary">
                  Installing the Script into MetaTrader 5
                </h2>
              </div>

              <div className="space-y-6">
                <div className="p-6 rounded-2xl border border-border-def bg-surface/40 flex flex-col md:flex-row items-stretch gap-6">
                  <div className="flex-1 flex flex-col justify-center space-y-3">
                    <h4 className="text-base font-bold text-txt-primary">1. Open MT5 Data Folder</h4>
                    <div className="p-3 rounded-xl bg-surface-elevated border border-border-sub text-xs font-semibold text-txt-primary">
                      File &rarr; Open Data Folder
                    </div>
                  </div>
                  <div className="flex-1 min-w-[340px] max-w-xl">
                    <HelpGifViewer
                      src={step2Gif}
                      alt="MT5 File Open Data Folder"
                      title="Visual Guide: Open MT5 Data Folder"
                      badge="Step 1"
                      onExpand={(src, title) => setExpandedGif({ src, title })}
                    />
                  </div>
                </div>

                <div className="p-6 rounded-2xl border border-border-def bg-surface/40 flex flex-col md:flex-row items-stretch gap-6">
                  <div className="flex-1 flex flex-col justify-center space-y-3">
                    <h4 className="text-base font-bold text-txt-primary">2. Copy Script to MQL5\Scripts</h4>
                    <div className="flex items-center justify-between p-3 rounded-xl bg-surface-elevated border border-border-sub font-mono text-xs text-txt-primary">
                      <span>MQL5\Scripts</span>
                      <button
                        type="button"
                        onClick={() => copyToClipboard('MQL5\\Scripts', 'scriptsPath')}
                        className="flex items-center gap-1 px-2.5 py-1 rounded bg-surface hover:bg-surface-hover border border-border-def text-[11px] font-sans font-medium text-txt-secondary cursor-pointer"
                      >
                        {copiedKey === 'scriptsPath' ? <Check className="w-3.5 h-3.5 text-status-success" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>Copy Path</span>
                      </button>
                    </div>
                  </div>
                  <div className="flex-1 min-w-[340px] max-w-xl">
                    <HelpGifViewer
                      src={step3Gif}
                      alt="Paste script into MQL5 Scripts"
                      title="Visual Guide: Copy Script to MQL5\Scripts"
                      badge="Step 2"
                      onExpand={(src, title) => setExpandedGif({ src, title })}
                    />
                  </div>
                </div>

                <div className="p-6 rounded-2xl border border-border-def bg-surface/40 flex flex-col md:flex-row items-stretch gap-6">
                  <div className="flex-1 flex flex-col justify-center space-y-3">
                    <h4 className="text-base font-bold text-txt-primary">3. Refresh Navigator Panel</h4>
                    <p className="text-xs text-txt-muted leading-relaxed">
                      Press <kbd className="font-mono bg-surface-elevated px-1.5 py-0.5 rounded border border-border-sub">Ctrl+N</kbd>, right-click <strong className="text-txt-primary">Scripts</strong>, and select <strong className="text-txt-primary">Refresh</strong>.
                    </p>
                  </div>
                  <div className="flex-1 min-w-[340px] max-w-xl">
                    <HelpGifViewer
                      src={step4Gif}
                      alt="Refresh Navigator scripts"
                      title="Visual Guide: Refresh Navigator Panel"
                      badge="Step 3"
                      onExpand={(src, title) => setExpandedGif({ src, title })}
                    />
                  </div>
                </div>

                <div className="p-6 rounded-2xl border border-border-def bg-surface/40 flex flex-col md:flex-row items-stretch gap-6">
                  <div className="flex-1 flex flex-col justify-center space-y-3">
                    <h4 className="text-base font-bold text-txt-primary">4. Add Symbols to Market Watch</h4>
                    <p className="text-xs text-txt-muted leading-relaxed">
                      Open Market Watch (<kbd className="font-mono bg-surface-elevated px-1.5 py-0.5 rounded border border-border-sub">Ctrl+M</kbd>) and add your desired pairs before dragging the script onto a chart.
                    </p>
                  </div>
                  <div className="flex-1 min-w-[340px] max-w-xl">
                    <HelpGifViewer
                      src={step5Gif}
                      alt="Add symbol to Market Watch"
                      title="Visual Guide: Add Symbols to Market Watch"
                      badge="Step 4"
                      onExpand={(src, title) => setExpandedGif({ src, title })}
                    />
                  </div>
                </div>
              </div>

              {nextStep && (
                <div className="flex items-center justify-between pt-4 border-t border-border-def/60">
                  <div className="text-xs text-txt-muted font-mono">Step 2 of 6: MT5 Installation</div>
                  <button
                    type="button"
                    onClick={() => setActiveSection(nextStep.id)}
                    className="flex items-center gap-2 px-4 py-2 rounded-xl bg-accent hover:bg-accent-hover text-txt-inverse text-xs font-semibold cursor-pointer"
                  >
                    <span>Next: {nextStep.label}</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              )}
            </section>
          )}

          {activeSection === 'permissions' && (
            <section className="space-y-6">
              <div>
                <div className="text-xs font-mono font-semibold text-amber-400 uppercase tracking-wider mb-1">
                  Mandatory Prerequisite
                </div>
                <h2 className="text-2xl font-bold text-txt-primary">Allow DLL Imports (Dependencies Tab)</h2>
              </div>

              <div className="p-6 rounded-2xl border border-amber-500/40 bg-amber-500/10 flex flex-col md:flex-row items-stretch gap-6">
                <div className="flex-1 flex flex-col justify-center space-y-4">
                  <div className="flex items-center gap-3">
                    <div className="p-2.5 rounded-xl bg-amber-500/20 text-amber-400">
                      <AlertTriangle className="w-6 h-6" />
                    </div>
                    <div>
                      <h3 className="text-base font-bold text-amber-400">Required MT5 Setting Before Running</h3>
                      <p className="text-xs text-txt-secondary mt-0.5">
                        Enable <strong className="text-amber-400">Allow DLL imports</strong> on the Dependencies tab.
                      </p>
                    </div>
                  </div>
                </div>

                <div className="flex-1 min-w-[340px] max-w-xl">
                  <HelpGifViewer
                    src={step6Gif}
                    alt="Enable DLL Imports and configure script"
                    title="Visual Guide: Allow DLL Imports (Dependencies Tab)"
                    badge="Crucial"
                    onExpand={(src, title) => setExpandedGif({ src, title })}
                  />
                </div>
              </div>

              {nextStep && (
                <div className="flex items-center justify-between pt-4 border-t border-border-def/60">
                  <div className="text-xs text-txt-muted font-mono">Step 3 of 6: DLL Permissions</div>
                  <button
                    type="button"
                    onClick={() => setActiveSection(nextStep.id)}
                    className="flex items-center gap-2 px-4 py-2 rounded-xl bg-accent hover:bg-accent-hover text-txt-inverse text-xs font-semibold cursor-pointer"
                  >
                    <span>Next: {nextStep.label}</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              )}
            </section>
          )}

          {activeSection === 'inputs' && (
            <section className="space-y-6">
              <div>
                <div className="text-xs font-mono font-semibold text-accent uppercase tracking-wider mb-1">
                  Script Configuration
                </div>
                <h2 className="text-2xl font-bold text-txt-primary">Script Input Parameters</h2>
              </div>

              <div className="flex flex-col lg:flex-row items-stretch gap-6">
                <div className="flex-1 rounded-2xl border border-border-def bg-surface/40 overflow-hidden divide-y divide-border-def">
                  <div className="p-5 space-y-1">
                    <div className="text-sm font-bold text-txt-primary font-mono">Symbol Mode</div>
                    <p className="text-xs text-txt-muted">Export Current Symbol or Top 5 symbols in Market Watch.</p>
                  </div>
                  <div className="p-5 space-y-1">
                    <div className="text-sm font-bold text-txt-primary font-mono">Export Mode</div>
                    <p className="text-xs text-txt-muted">Single File (M1) or Multi File (m1, m5, h1, d1 per symbol folder).</p>
                  </div>
                  <div className="p-5 space-y-1">
                    <div className="text-sm font-bold text-txt-primary font-mono">File Write Mode</div>
                    <p className="text-xs text-txt-muted">Append for incremental updates or Overwrite for full re-export.</p>
                  </div>
                  <div className="p-5 space-y-1">
                    <div className="text-sm font-bold text-txt-primary font-mono">External Export Path</div>
                    <p className="text-xs text-txt-muted">Optional destination folder path outside MQL5\Files\MyExports.</p>
                  </div>
                </div>

                <div className="w-full lg:w-[480px] shrink-0">
                  <HelpGifViewer
                    src={step6Gif}
                    alt="Configuring inputs tab in MT5 script"
                    title="Visual Guide: Setting Inputs & Export Path"
                    badge="Inputs"
                    onExpand={(src, title) => setExpandedGif({ src, title })}
                  />
                </div>
              </div>

              {nextStep && (
                <div className="flex items-center justify-between pt-4 border-t border-border-def/60">
                  <div className="text-xs text-txt-muted font-mono">Step 4 of 6: Script Inputs &amp; Modes</div>
                  <button
                    type="button"
                    onClick={() => setActiveSection(nextStep.id)}
                    className="flex items-center gap-2 px-4 py-2 rounded-xl bg-accent hover:bg-accent-hover text-txt-inverse text-xs font-semibold cursor-pointer"
                  >
                    <span>Next: {nextStep.label}</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              )}
            </section>
          )}

          {activeSection === 'folder-structure' && (
            <section className="space-y-6">
              <div>
                <div className="text-xs font-mono font-semibold text-accent uppercase tracking-wider mb-1">
                  Folder Hierarchy &amp; Import
                </div>
                <h2 className="text-2xl font-bold text-txt-primary">Data Folder Structure</h2>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="p-6 rounded-2xl border border-border-def bg-surface/40 space-y-3 font-mono text-xs">
                  <div className="text-[10px] uppercase font-bold text-txt-muted tracking-wider">
                    Recommended Folder Layout
                  </div>
                  <pre className="p-4 rounded-xl bg-surface-elevated border border-border-sub text-txt-primary overflow-x-auto leading-relaxed">
{`MyData/
├── EURUSD/
│   ├── m1.csv
│   └── h1.csv
└── GBPUSD/
    └── m1.csv`}
                  </pre>
                </div>

                <HelpGifViewer
                  src={step7Gif}
                  alt="Importing data folder into FX Freeplay"
                  title="Visual Demonstration: Data Folder Structure"
                  badge="Step 7"
                  onExpand={(src, title) => setExpandedGif({ src, title })}
                />
              </div>

              {nextStep && (
                <div className="flex items-center justify-between pt-4 border-t border-border-def/60">
                  <div className="text-xs text-txt-muted font-mono">Step 5 of 6: Data Folder Format</div>
                  <button
                    type="button"
                    onClick={() => setActiveSection(nextStep.id)}
                    className="flex items-center gap-2 px-4 py-2 rounded-xl bg-accent hover:bg-accent-hover text-txt-inverse text-xs font-semibold cursor-pointer"
                  >
                    <span>Next: {nextStep.label}</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              )}
            </section>
          )}

          {activeSection === 'replay-accuracy' && (
            <section className="space-y-6">
              <div>
                <div className="text-xs font-mono font-semibold text-accent uppercase tracking-wider mb-1">
                  Simulation Integrity
                </div>
                <h2 className="text-2xl font-bold text-txt-primary">Closed Candles Guarantee</h2>
              </div>

              <div className="p-6 rounded-2xl border border-border-def bg-surface/40 space-y-4">
                <div className="flex items-center gap-3">
                  <div className="p-2 rounded-xl bg-accent-muted text-accent">
                    <CheckCircle2 className="w-6 h-6" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-txt-primary">100% Deterministic Replay Simulation</h3>
                    <p className="text-xs text-txt-muted mt-0.5">No look-ahead bias and no mutating incomplete bars.</p>
                  </div>
                </div>
                <p className="text-xs text-txt-muted leading-relaxed">
                  Only fully closed candles are exported by <code className="text-accent font-mono">Candlesticks_Data_Export.ex5</code>.
                </p>
              </div>

              <div className="flex items-center justify-end">
                <button
                  type="button"
                  onClick={() => navigate('home')}
                  className="px-4 py-2 rounded-xl bg-accent hover:bg-accent-hover text-txt-inverse text-xs font-semibold cursor-pointer"
                >
                  Return to Home
                </button>
              </div>
            </section>
          )}
        </main>
      </div>

      {expandedGif && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center backdrop-blur-md p-6"
          onClick={() => setExpandedGif(null)}
        >
          <div className="relative max-w-6xl w-full flex flex-col items-center max-h-[95vh]" onClick={(e) => e.stopPropagation()}>
            <div className="w-full flex items-center justify-between pb-3 text-txt-primary px-1">
              <span className="text-xs sm:text-sm font-mono font-semibold">{expandedGif.title}</span>
              <button
                type="button"
                onClick={() => setExpandedGif(null)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-surface hover:bg-surface-hover border border-border-def text-txt-secondary hover:text-txt-primary cursor-pointer"
              >
                <X className="w-4 h-4 text-accent" />
                <span className="text-xs font-semibold">Close</span>
              </button>
            </div>
            <div
              className="rounded-2xl overflow-hidden border border-border-def bg-black shadow-2xl flex items-center justify-center max-h-[85vh] w-full cursor-zoom-out"
              onClick={() => setExpandedGif(null)}
            >
              <img src={expandedGif.src} alt={expandedGif.title} className="max-h-[85vh] w-auto max-w-full object-contain" />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
