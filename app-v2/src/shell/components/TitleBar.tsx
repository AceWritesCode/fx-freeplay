import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Maximize2,
  Minus,
  MoreHorizontal,
  RotateCw,
  Square,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useAppContext } from '@v2/shell/useAppContext';

const SCALE_PRESETS: ReadonlyArray<{ label: string; value: number }> = [
  { label: '70%', value: 0.7 },
  { label: '75%', value: 0.75 },
  { label: '80%', value: 0.8 },
  { label: '85%', value: 0.85 },
  { label: '90%', value: 0.9 },
  { label: '100%', value: 1.0 },
  { label: '110%', value: 1.1 },
  { label: '125%', value: 1.25 },
];

export const TitleBar: React.FC = () => {
  const { updateState, navigate } = useAppContext();
  const isElectron =
    typeof window !== 'undefined' && Boolean(window.electronAPI?.minimizeWindow);
  const [isMaximized, setIsMaximized] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [scaleMode, setScaleMode] = useState<'auto' | number>('auto');
  const [scaleFactor, setScaleFactor] = useState<number>(1.0);
  const menuWrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const api = window.electronAPI;
    if (!api?.minimizeWindow) return;

    void api.isMaximized?.().then((max) => setIsMaximized(Boolean(max)));
    void api.getUiScale?.().then((st) => {
      if (!st) return;
      setScaleMode(st.mode);
      setScaleFactor(st.factor);
    });

    const unsub = api.onMaximizedChange?.((max) => setIsMaximized(max));
    const unsubScale = api.onUiScaleChange?.((st) => {
      if (!st) return;
      setScaleMode(st.mode);
      setScaleFactor(st.factor);
    });
    const handleResize = () => {
      void api.isMaximized?.().then((max) => setIsMaximized(Boolean(max)));
    };
    window.addEventListener('resize', handleResize);

    return () => {
      unsub?.();
      unsubScale?.();
      window.removeEventListener('resize', handleResize);
    };
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuWrapRef.current && !menuWrapRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  if (!isElectron) return null;

  const applyScale = (mode: 'auto' | number) => {
    void window.electronAPI?.setUiScale?.(mode).then((st) => {
      if (!st) return;
      setScaleMode(st.mode);
      setScaleFactor(st.factor);
    });
  };

  const stepScale = (delta: number) => {
    const next = Math.max(0.6, Math.min(1.5, Math.round((scaleFactor + delta) * 100) / 100));
    applyScale(next);
  };

  const handleMinimize = (e: React.MouseEvent) => {
    e.stopPropagation();
    setMenuOpen(false);
    window.electronAPI?.minimizeWindow?.();
  };

  const handleToggleMaximize = (e: React.MouseEvent) => {
    e.stopPropagation();
    setMenuOpen(false);
    window.electronAPI?.toggleMaximizeWindow?.();
  };

  const handleClose = (e: React.MouseEvent) => {
    e.stopPropagation();
    setMenuOpen(false);
    window.electronAPI?.closeWindow?.();
  };

  const pctLabel = `${Math.round(scaleFactor * 100)}%`;

  return (
    <div
      data-app-titlebar="true"
      className="w-full h-8 bg-surface border-b border-border-def flex items-center justify-between select-none shrink-0 z-50 text-xs font-semibold text-txt-secondary transition-colors duration-150 relative"
      onDoubleClick={handleToggleMaximize}
      style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
    >
      <div className="flex items-center gap-2 pl-3 pointer-events-none">
        <svg
          className="w-3.5 h-3.5 text-accent shrink-0"
          viewBox="0 0 200 200"
          xmlns="http://www.w3.org/2000/svg"
        >
          <path fill="var(--text-muted, #787b86)" d="M 30 110 L 30 70 L 70 30 L 170 30 L 130 70 L 70 70 Z" />
          <path fill="currentColor" d="M 30 170 L 30 130 L 70 90 L 140 90 L 100 130 L 70 130 Z" />
        </svg>
        <span className="tracking-wide text-[11px] font-bold text-txt-primary">
          FX Freeplay
        </span>
      </div>

      <div
        className="flex items-center h-full"
        style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
      >
        {updateState.status === 'available' && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              navigate('updates');
            }}
            className="mr-1.5 flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-accent hover:bg-accent-hover text-txt-inverse text-[10px] font-semibold leading-4 shadow-xs transition-colors cursor-pointer"
            title="View and install available update"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-txt-inverse" />
            <span>
              Update Available{updateState.latestVersion ? ` (v${updateState.latestVersion})` : ''}
            </span>
          </button>
        )}

        {updateState.status === 'downloading' && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              navigate('updates');
            }}
            className="mr-1.5 flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-surface-elevated border border-border-def text-txt-secondary text-[10px] font-semibold leading-4 cursor-pointer"
            title="View update download progress"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-accent animate-pulse" />
            <span>Downloading {updateState.downloadProgress}%</span>
          </button>
        )}

        {updateState.status === 'downloaded' && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              navigate('updates');
            }}
            className="mr-1.5 flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-status-success text-txt-inverse text-[10px] font-semibold leading-4 shadow-xs transition-opacity hover:opacity-90 cursor-pointer"
            title="Update ready — open Updates to install"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-txt-inverse" />
            <span>Update Ready</span>
          </button>
        )}

        <div ref={menuWrapRef} className="relative h-full">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setMenuOpen((prev) => !prev);
            }}
            className={`h-full w-10 flex items-center justify-center transition-colors duration-100 cursor-pointer ${
              menuOpen
                ? 'bg-surface-active text-txt-primary'
                : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
            }`}
            title={`Display & Controls (${scaleMode === 'auto' ? `Auto ${pctLabel}` : pctLabel})`}
            aria-label="Display and window controls"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
          >
            <MoreHorizontal className="w-3.5 h-3.5" />
          </button>

          {menuOpen && (
            <div
              role="menu"
              onDoubleClick={(e) => e.stopPropagation()}
              className="absolute right-0 top-full mt-1 w-56 rounded-xl bg-surface border border-border-def shadow-2xl p-2 flex flex-col gap-1.5 z-[9999] text-xs font-normal"
            >
              <div className="flex items-center justify-between px-2 pt-0.5 pb-1">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-txt-muted">
                  UI Scale
                </span>
                <span className="font-mono text-[11px] font-semibold text-txt-primary">
                  {scaleMode === 'auto' ? `Auto · ${pctLabel}` : pctLabel}
                </span>
              </div>

              <div className="flex items-center gap-1 px-1">
                <button
                  type="button"
                  onClick={() => stepScale(-0.05)}
                  className="flex-1 h-7 rounded-lg border border-border-def bg-app-bg/50 hover:bg-surface-hover text-txt-primary flex items-center justify-center cursor-pointer transition-colors"
                  title="Zoom Out (Ctrl+-)"
                  aria-label="Zoom out"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => applyScale('auto')}
                  className={`px-3 h-7 rounded-lg border text-[11px] font-semibold cursor-pointer transition-colors ${
                    scaleMode === 'auto'
                      ? 'border-accent bg-accent/15 text-accent'
                      : 'border-border-def bg-app-bg/50 hover:bg-surface-hover text-txt-primary'
                  }`}
                  title="Auto Fit Screen (Ctrl+0)"
                >
                  Auto
                </button>
                <button
                  type="button"
                  onClick={() => stepScale(0.05)}
                  className="flex-1 h-7 rounded-lg border border-border-def bg-app-bg/50 hover:bg-surface-hover text-txt-primary flex items-center justify-center cursor-pointer transition-colors"
                  title="Zoom In (Ctrl+=)"
                  aria-label="Zoom in"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="h-[1px] bg-border-sub my-0.5" />

              <div className="grid grid-cols-4 gap-1 px-1">
                {SCALE_PRESETS.map((preset) => {
                  const active =
                    scaleMode !== 'auto' && Math.abs(scaleMode - preset.value) < 0.005;
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => applyScale(preset.value)}
                      className={`h-7 rounded-md border text-[11px] font-medium cursor-pointer transition-colors ${
                        active
                          ? 'border-accent bg-accent/15 text-accent font-semibold'
                          : 'border-border-sub hover:border-border-def hover:bg-surface-hover text-txt-secondary hover:text-txt-primary'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>

              <div className="h-[1px] bg-border-sub my-0.5" />

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  applyScale('auto');
                  setMenuOpen(false);
                }}
                className="w-full px-2 py-1.5 rounded-lg hover:bg-surface-hover text-txt-primary flex items-center justify-between cursor-pointer transition-colors"
              >
                <span>Fit to Screen (Auto)</span>
                {scaleMode === 'auto' && <Check className="w-3.5 h-3.5 text-accent" />}
              </button>

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  window.electronAPI?.toggleFullScreen?.();
                }}
                className="w-full px-2 py-1.5 rounded-lg hover:bg-surface-hover text-txt-primary flex items-center justify-between cursor-pointer transition-colors"
              >
                <span className="flex items-center gap-2">
                  <Maximize2 className="w-3.5 h-3.5 text-txt-muted" />
                  <span>Full Screen</span>
                </span>
                <span className="text-[10px] font-mono text-txt-muted">F11</span>
              </button>

              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  window.electronAPI?.reloadWindow?.();
                }}
                className="w-full px-2 py-1.5 rounded-lg hover:bg-surface-hover text-txt-primary flex items-center gap-2 cursor-pointer transition-colors"
              >
                <RotateCw className="w-3.5 h-3.5 text-txt-muted" />
                <span>Reload Window</span>
              </button>
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={handleMinimize}
          className="h-full w-11 flex items-center justify-center text-txt-muted hover:text-txt-primary hover:bg-surface-hover transition-colors duration-100 cursor-pointer"
          title="Minimize"
          aria-label="Minimize"
        >
          <Minus className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={handleToggleMaximize}
          className="h-full w-11 flex items-center justify-center text-txt-muted hover:text-txt-primary hover:bg-surface-hover transition-colors duration-100 cursor-pointer"
          title={isMaximized ? 'Restore' : 'Maximize'}
          aria-label={isMaximized ? 'Restore' : 'Maximize'}
        >
          {isMaximized ? (
            <Copy className="w-3 h-3 transform rotate-90" />
          ) : (
            <Square className="w-3 h-3" />
          )}
        </button>

        <button
          type="button"
          onClick={handleClose}
          className="h-full w-11 flex items-center justify-center text-txt-muted hover:text-white hover:bg-status-error transition-colors duration-100 cursor-pointer"
          title="Close"
          aria-label="Close"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
