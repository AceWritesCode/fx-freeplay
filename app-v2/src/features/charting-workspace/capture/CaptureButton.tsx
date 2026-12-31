import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Copy,
  Download,
  Film,
  Settings,
  Video,
} from 'lucide-react';
import { CameraTvIcon } from '../components/ToolIcons';
import type { CaptureSettingsState, CaptureType, ScreenshotDestination } from '../types/workspace';

interface CaptureButtonProps {
  settings: CaptureSettingsState;
  onSelectDestination: (dest: ScreenshotDestination) => void;
  onOpenModal: (mode: CaptureType) => void;
  onExecuteCapture: (mode: CaptureType, destination?: ScreenshotDestination) => void;
}

export const CaptureButton: React.FC<CaptureButtonProps> = ({
  settings,
  onSelectDestination,
  onOpenModal,
  onExecuteCapture,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [menuView, setMenuView] = useState<'main' | 'screenshot_destination'>('main');

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (menuView === 'screenshot_destination') {
          setMenuView('main');
        } else {
          setIsOpen(false);
        }
      }
    };
    window.addEventListener('keydown', handleKey, true);
    return () => window.removeEventListener('keydown', handleKey, true);
  }, [isOpen, menuView]);

  const handleClose = () => {
    setMenuView('main');
    setIsOpen(false);
  };

  const handleScreenshotClick = () => {
    if (settings.rememberSettings.screenshot) {
      setMenuView('screenshot_destination');
    } else {
      handleClose();
      onOpenModal('screenshot');
    }
  };

  const handleVideoClick = () => {
    handleClose();
    if (settings.rememberSettings.video) {
      onExecuteCapture('video');
    } else {
      onOpenModal('video');
    }
  };

  const handleGifClick = () => {
    handleClose();
    onExecuteCapture('gif');
  };

  const handleDestinationSelect = (dest: ScreenshotDestination) => {
    onSelectDestination(dest);
    handleClose();
    onExecuteCapture('screenshot', dest);
  };

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => {
          setMenuView('main');
          setIsOpen((prev) => !prev);
        }}
        aria-label="Capture & Recording"
        aria-expanded={isOpen}
        aria-haspopup="true"
        title="Capture & Recording (Screenshot, Video, GIF)"
        className={`h-8 w-8 rounded-lg flex items-center justify-center transition-all cursor-pointer border ${
          isOpen
            ? 'bg-surface-hover text-accent border-accent/40 shadow-sm'
            : 'bg-app-bg/60 hover:bg-surface-hover text-txt-muted hover:text-txt-primary border-border-sub hover:border-border-def'
        }`}
      >
        <CameraTvIcon className="w-[18px] h-[18px]" />
      </button>

      {isOpen && (
        <>
          <div className="fixed inset-0 z-30 cursor-default" onClick={handleClose} />

          <div
            role="menu"
            aria-label="Capture options"
            className="absolute top-full right-0 mt-1.5 z-40 w-72 bg-surface border border-border-def rounded-xl shadow-2xl p-2 flex flex-col gap-1 text-left select-none"
          >
            {menuView === 'main' ? (
              <>
                <div className="px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-txt-muted flex items-center justify-between">
                  <span>Capture &amp; Recording</span>
                </div>
                <div className="h-px bg-border-sub mb-0.5" />

                {/* Option 1: Screenshot */}
                <div className="flex items-center group rounded-lg hover:bg-surface-hover transition-colors">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={handleScreenshotClick}
                    className="flex-1 flex items-start gap-3 p-2 text-left cursor-pointer min-w-0"
                  >
                    <div className="p-1.5 rounded-md bg-surface-elevated group-hover:bg-accent-muted border border-border-sub text-txt-secondary group-hover:text-accent flex-shrink-0 transition-colors">
                      <CameraTvIcon className="w-[18px] h-[18px]" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="text-xs font-semibold text-txt-primary group-hover:text-accent transition-colors">
                        Screenshot
                      </div>
                      <div className="text-[11px] text-txt-muted leading-snug mt-0.5">
                        {settings.rememberSettings.screenshot
                          ? 'Select output destination...'
                          : 'Capture the selected chart or workspace'}
                      </div>
                    </div>
                  </button>
                  <button
                    type="button"
                    title="Configure Screenshot Settings"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleClose();
                      onOpenModal('screenshot');
                    }}
                    className="p-1.5 mr-1.5 rounded-md text-txt-muted hover:text-txt-primary hover:bg-surface-elevated transition-colors cursor-pointer"
                  >
                    <Settings className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Option 2: Video */}
                <div className="flex items-center group rounded-lg hover:bg-surface-hover transition-colors">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={handleVideoClick}
                    className="flex-1 flex items-start gap-3 p-2 text-left cursor-pointer min-w-0"
                  >
                    <div className="p-1.5 rounded-md bg-surface-elevated group-hover:bg-accent-muted border border-border-sub text-txt-secondary group-hover:text-accent flex-shrink-0 transition-colors">
                      <Video className="w-4 h-4" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="text-xs font-semibold text-txt-primary group-hover:text-accent transition-colors">
                        Video
                      </div>
                      <div className="text-[11px] text-txt-muted leading-snug mt-0.5">
                        {settings.rememberSettings.video
                          ? 'Record with saved preferences'
                          : 'Record the selected chart or workspace'}
                      </div>
                    </div>
                  </button>
                  <button
                    type="button"
                    title="Configure Video Settings"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleClose();
                      onOpenModal('video');
                    }}
                    className="p-1.5 mr-1.5 rounded-md text-txt-muted hover:text-txt-primary hover:bg-surface-elevated transition-colors cursor-pointer"
                  >
                    <Settings className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Option 3: GIF (no gear icon, matching original Vela) */}
                <div className="flex items-center group rounded-lg hover:bg-surface-hover transition-colors">
                  <button
                    type="button"
                    role="menuitem"
                    onClick={handleGifClick}
                    className="flex-1 flex items-start gap-3 p-2 text-left cursor-pointer min-w-0"
                  >
                    <div className="p-1.5 rounded-md bg-surface-elevated group-hover:bg-accent-muted border border-border-sub text-txt-secondary group-hover:text-accent flex-shrink-0 transition-colors">
                      <Film className="w-4 h-4" />
                    </div>
                    <div className="flex-1 min-w-0">
                      <div className="text-xs font-semibold text-txt-primary group-hover:text-accent transition-colors">
                        GIF
                      </div>
                      <div className="text-[11px] text-txt-muted leading-snug mt-0.5">
                        Record chart workspace to animated GIF (max 60s)
                      </div>
                    </div>
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="px-1 py-1 flex items-center justify-between">
                  <button
                    type="button"
                    onClick={() => setMenuView('main')}
                    className="flex items-center gap-1.5 px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider text-txt-muted hover:text-txt-primary hover:bg-surface-elevated transition-colors cursor-pointer"
                  >
                    <ArrowLeft className="w-3 h-3" />
                    <span>Screenshot Destination</span>
                  </button>
                  <button
                    type="button"
                    title="Configure Screenshot Settings"
                    onClick={() => {
                      handleClose();
                      onOpenModal('screenshot');
                    }}
                    className="p-1 rounded text-txt-muted hover:text-txt-primary hover:bg-surface-elevated transition-colors cursor-pointer"
                  >
                    <Settings className="w-3.5 h-3.5" />
                  </button>
                </div>
                <div className="h-px bg-border-sub mb-0.5" />

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => handleDestinationSelect('device')}
                  className="w-full flex items-start gap-3 p-2 rounded-lg hover:bg-surface-hover transition-colors text-left group cursor-pointer"
                >
                  <div className="p-1.5 rounded-md bg-surface-elevated group-hover:bg-accent-muted border border-border-sub text-txt-secondary group-hover:text-accent flex-shrink-0 transition-colors">
                    <Download className="w-4 h-4" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="text-xs font-semibold text-txt-primary group-hover:text-accent transition-colors">
                      Save to Device
                    </div>
                    <div className="text-[11px] text-txt-muted leading-snug mt-0.5">
                      Download image file directly to disk
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => handleDestinationSelect('clipboard')}
                  className="w-full flex items-start gap-3 p-2 rounded-lg hover:bg-surface-hover transition-colors text-left group cursor-pointer"
                >
                  <div className="p-1.5 rounded-md bg-surface-elevated group-hover:bg-accent-muted border border-border-sub text-txt-secondary group-hover:text-accent flex-shrink-0 transition-colors">
                    <Copy className="w-4 h-4" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="text-xs font-semibold text-txt-primary group-hover:text-accent transition-colors">
                      Copy to Clipboard
                    </div>
                    <div className="text-[11px] text-txt-muted leading-snug mt-0.5">
                      Copy image directly to clipboard
                    </div>
                  </div>
                </button>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
};
