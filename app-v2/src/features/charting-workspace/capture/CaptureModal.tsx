import React, { useEffect } from 'react';
import { ArrowRight, Bookmark, Camera, Video, X } from 'lucide-react';
import type { CaptureSettingsState, CaptureType } from '../types/workspace';
import { ScreenshotSettingsView, VideoSettingsView } from './CaptureSettingsViews';

interface CaptureModalProps {
  isOpen: boolean;
  mode: CaptureType;
  settings: CaptureSettingsState;
  onChangeSettings: (next: CaptureSettingsState) => void;
  onAttemptExecute: (mode: CaptureType) => void;
  onClose: () => void;
}

export const CaptureModal: React.FC<CaptureModalProps> = ({
  isOpen,
  mode,
  settings,
  onChangeSettings,
  onAttemptExecute,
  onClose,
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey, true);
    return () => window.removeEventListener('keydown', handleKey, true);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const isVideo = mode === 'video';
  const rememberKey = isVideo ? 'video' : 'screenshot';

  const headerDetails = isVideo
    ? {
        icon: <Video className="w-5 h-5 text-status-success" />,
        title: 'Video Recording Configuration',
        subtitle: 'Configure container format, frame rate, and audio commentary',
      }
    : {
        icon: <Camera className="w-5 h-5 text-accent" />,
        title: 'Screenshot Configuration',
        subtitle: 'Customize image format, resolution, and output destinations',
      };

  return (
    <div
      className="fixed top-8 inset-x-0 bottom-0 z-50 flex items-center justify-center backdrop-blur-xs font-sans p-4 overflow-auto"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={headerDetails.title}
        className="bg-modal-bg border border-border-def rounded-xl max-w-lg w-full shadow-2xl overflow-hidden flex flex-col text-txt-secondary"
      >
        {/* MODAL HEADER */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-border-sub bg-surface">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-surface-elevated rounded-lg border border-border-sub flex-shrink-0">
              {headerDetails.icon}
            </div>
            <div>
              <h2 className="text-sm font-bold text-txt-primary tracking-tight leading-tight">
                {headerDetails.title}
              </h2>
              <p className="text-[11px] text-txt-muted mt-0.5">{headerDetails.subtitle}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="text-txt-muted hover:text-txt-primary hover:bg-surface-hover p-1.5 rounded-lg transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* MODAL BODY */}
        <div className="p-6 max-h-[70vh] overflow-y-auto">
          {isVideo ? (
            <VideoSettingsView
              config={settings.videoConfig}
              onChange={(patch) =>
                onChangeSettings({
                  ...settings,
                  videoConfig: { ...settings.videoConfig, ...patch },
                })
              }
            />
          ) : (
            <ScreenshotSettingsView
              config={settings.screenshotConfig}
              onChange={(patch) =>
                onChangeSettings({
                  ...settings,
                  screenshotConfig: { ...settings.screenshotConfig, ...patch },
                })
              }
            />
          )}
        </div>

        {/* MODAL FOOTER */}
        <div className="px-6 py-3.5 border-t border-border-sub bg-surface flex flex-col sm:flex-row items-center justify-between gap-3">
          <div
            onClick={() =>
              onChangeSettings({
                ...settings,
                rememberSettings: {
                  ...settings.rememberSettings,
                  [rememberKey]: !settings.rememberSettings[rememberKey],
                },
              })
            }
            className="flex items-center gap-2 cursor-pointer select-none group"
            title={`Remember settings for ${rememberKey}`}
          >
            <Bookmark
              className={`w-3.5 h-3.5 transition-colors ${
                settings.rememberSettings[rememberKey]
                  ? 'text-accent'
                  : 'text-txt-muted group-hover:text-txt-primary'
              }`}
            />
            <span className="text-xs font-medium text-txt-muted group-hover:text-txt-primary transition-colors">
              Remember {rememberKey} settings
            </span>
            <div
              role="switch"
              aria-checked={settings.rememberSettings[rememberKey]}
              className={`w-7 h-4 rounded-full relative ml-1 transition-colors duration-200 ${
                settings.rememberSettings[rememberKey]
                  ? 'bg-accent'
                  : 'bg-surface-elevated border border-border-def'
              }`}
            >
              <div
                className={`w-3 h-3 rounded-full absolute top-[1px] left-[1px] transition-transform duration-200 ${
                  settings.rememberSettings[rememberKey]
                    ? 'bg-txt-inverse translate-x-[13px]'
                    : 'bg-txt-muted translate-x-0'
                }`}
              />
            </div>
          </div>

          <div className="flex items-center gap-2.5 w-full sm:w-auto justify-end">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-semibold text-txt-secondary hover:text-txt-primary hover:bg-surface-hover rounded-lg transition-colors cursor-pointer border border-transparent hover:border-border-sub"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => onAttemptExecute(mode)}
              className="flex items-center gap-1.5 px-4 py-2 bg-accent hover:bg-accent-hover text-txt-inverse rounded-lg text-xs font-bold shadow-md transition-all cursor-pointer"
            >
              <span>Continue</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
