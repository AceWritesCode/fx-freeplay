import React, { useEffect, useState } from 'react';
import { Copy, Minus, Square, X } from 'lucide-react';

export const TitleBar: React.FC = () => {
  const isElectron =
    typeof window !== 'undefined' && Boolean(window.electronAPI?.minimizeWindow);
  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    const api = window.electronAPI;
    if (!api?.minimizeWindow) return;

    void api.isMaximized?.().then((max) => setIsMaximized(Boolean(max)));

    const unsub = api.onMaximizedChange?.((max) => setIsMaximized(max));
    const handleResize = () => {
      void api.isMaximized?.().then((max) => setIsMaximized(Boolean(max)));
    };
    window.addEventListener('resize', handleResize);

    return () => {
      unsub?.();
      window.removeEventListener('resize', handleResize);
    };
  }, []);

  if (!isElectron) return null;

  const handleMinimize = (e: React.MouseEvent) => {
    e.stopPropagation();
    window.electronAPI?.minimizeWindow?.();
  };

  const handleToggleMaximize = (e: React.MouseEvent) => {
    e.stopPropagation();
    window.electronAPI?.toggleMaximizeWindow?.();
  };

  const handleClose = (e: React.MouseEvent) => {
    e.stopPropagation();
    window.electronAPI?.closeWindow?.();
  };

  return (
    <div
      className="w-full h-8 bg-surface border-b border-border-def flex items-center justify-between select-none shrink-0 z-50 text-xs font-semibold text-txt-secondary transition-colors duration-150"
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
