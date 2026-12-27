import React, { useState } from 'react';
import {
  Bookmark,
  Camera,
  Check,
  Clock,
  Copy,
  Crop,
  Download,
  LayoutGrid,
  Mic,
  RotateCcw,
  Sliders,
  Sparkles,
  Video,
} from 'lucide-react';
import { DEFAULT_CAPTURE_SETTINGS } from '../state/workspaceDefaults';
import type {
  CaptureRememberState,
  CaptureSettingsState,
  ScreenshotConfig,
  VideoConfig,
} from '../types/workspace';

interface ScreenshotSettingsViewProps {
  config: ScreenshotConfig;
  onChange: (patch: Partial<ScreenshotConfig>) => void;
}

export const ScreenshotSettingsView: React.FC<ScreenshotSettingsViewProps> = ({
  config,
  onChange,
}) => {
  const handleSelectOutput = (destination: 'device' | 'clipboard') => {
    onChange({
      saveToDevice: destination === 'device',
      copyToClipboard: destination === 'clipboard',
    });
  };

  return (
    <div className="space-y-5 select-none text-left">
      {/* OUTPUT DESTINATION */}
      <div>
        <div className="text-[10px] font-bold uppercase tracking-wider text-txt-muted mb-2">
          Output Destination
        </div>
        <div role="radiogroup" aria-label="Output Destination" className="grid grid-cols-2 gap-2">
          <button
            type="button"
            role="radio"
            aria-checked={config.saveToDevice}
            onClick={() => handleSelectOutput('device')}
            className={`flex items-center gap-2.5 p-3 rounded-lg border text-left transition-all cursor-pointer ${
              config.saveToDevice
                ? 'bg-accent-muted border-accent/60 text-txt-primary ring-1 ring-accent/30 shadow-xs'
                : 'bg-surface hover:bg-surface-hover border-border-sub text-txt-muted hover:text-txt-primary'
            }`}
          >
            <Download className={`w-4 h-4 ${config.saveToDevice ? 'text-accent' : 'text-txt-muted'}`} />
            <div className="flex-1 min-w-0">
              <div className="text-xs font-semibold leading-tight">Save to Device</div>
              <div className="text-[10px] text-txt-muted mt-0.5">Download file</div>
            </div>
          </button>

          <button
            type="button"
            role="radio"
            aria-checked={config.copyToClipboard}
            onClick={() => handleSelectOutput('clipboard')}
            className={`flex items-center gap-2.5 p-3 rounded-lg border text-left transition-all cursor-pointer ${
              config.copyToClipboard
                ? 'bg-accent-muted border-accent/60 text-txt-primary ring-1 ring-accent/30 shadow-xs'
                : 'bg-surface hover:bg-surface-hover border-border-sub text-txt-muted hover:text-txt-primary'
            }`}
          >
            <Copy className={`w-4 h-4 ${config.copyToClipboard ? 'text-accent' : 'text-txt-muted'}`} />
            <div className="flex-1 min-w-0">
              <div className="text-xs font-semibold leading-tight">Copy to Clipboard</div>
              <div className="text-[10px] text-txt-muted mt-0.5">Paste anywhere</div>
            </div>
          </button>
        </div>
      </div>

      {/* IMAGE FORMAT */}
      <div>
        <div className="text-[10px] font-bold uppercase tracking-wider text-txt-muted mb-2">
          Image Format
        </div>
        <div className="grid grid-cols-3 gap-1.5 p-1 bg-app-bg rounded-lg border border-border-sub">
          {(
            [
              { fmt: 'png', label: 'PNG', tooltip: 'PNG — Lossless quality for charts and text.' },
              { fmt: 'jpeg', label: 'JPEG', tooltip: 'JPEG — Smaller file for sharing.' },
              { fmt: 'webp', label: 'WebP', tooltip: 'WebP — Modern compact image format.' },
            ] as const
          ).map(({ fmt, label, tooltip }) => {
            const isActive = config.format === fmt;
            return (
              <button
                key={fmt}
                type="button"
                title={tooltip}
                onClick={() => onChange({ format: fmt })}
                className={`py-1.5 px-3 rounded-md text-xs font-semibold uppercase tracking-wider transition-all cursor-pointer ${
                  isActive
                    ? 'bg-accent text-txt-inverse shadow-sm'
                    : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      {/* COMPRESSION QUALITY (Only for lossy formats) */}
      {config.format !== 'png' && (
        <div>
          <div className="flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-txt-muted mb-2">
            <span className="flex items-center gap-1.5">
              <Sliders className="w-3 h-3" />
              Compression Quality
            </span>
            <span className="font-mono text-accent">{Math.round(config.quality * 100)}%</span>
          </div>
          <input
            type="range"
            min="0.5"
            max="1.0"
            step="0.05"
            value={config.quality}
            onChange={(e) => onChange({ quality: parseFloat(e.target.value) })}
            className="w-full accent-accent bg-surface-elevated h-1.5 rounded-lg cursor-pointer"
          />
          <div className="flex justify-between text-[10px] text-txt-muted mt-1 font-mono">
            <span>50% (Compact)</span>
            <span>92% (Balanced)</span>
            <span>100% (Maximum)</span>
          </div>
        </div>
      )}

      {/* RESOLUTION SCALE */}
      <div>
        <div className="text-[10px] font-bold uppercase tracking-wider text-txt-muted mb-2">
          Resolution Scale
        </div>
        <div className="grid grid-cols-3 gap-1.5 p-1 bg-app-bg rounded-lg border border-border-sub">
          {(
            [
              { scale: 1, label: '1×', desc: 'Standard' },
              { scale: 2, label: '2×', desc: 'Retina / 2K' },
              { scale: 4, label: '4×', desc: 'Ultra HD / 4K' },
            ] as const
          ).map(({ scale, label, desc }) => {
            const isActive = config.resolutionScale === scale;
            return (
              <button
                key={scale}
                type="button"
                onClick={() => onChange({ resolutionScale: scale })}
                className={`py-1.5 px-2 rounded-md text-center transition-all cursor-pointer ${
                  isActive
                    ? 'bg-accent text-txt-inverse shadow-sm'
                    : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
                }`}
              >
                <div className="text-xs font-bold leading-tight">{label}</div>
                <div
                  className={`text-[9px] ${isActive ? 'text-txt-inverse/80' : 'text-txt-muted'} mt-0.5`}
                >
                  {desc}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* SCREENSHOT FEEDBACK */}
      <div>
        <div className="text-[10px] font-bold uppercase tracking-wider text-txt-muted mb-2">
          Screenshot Feedback
        </div>
        <div className="grid grid-cols-2 gap-1.5 p-1 bg-app-bg rounded-lg border border-border-sub">
          {(
            [
              { mode: 'preview', label: 'Preview', desc: 'Show preview immediately' },
              { mode: 'silent', label: 'Silent', desc: 'Small footer toast' },
            ] as const
          ).map(({ mode, label, desc }) => {
            const isActive = config.feedbackMode === mode;
            return (
              <button
                key={mode}
                type="button"
                onClick={() => onChange({ feedbackMode: mode })}
                className={`py-1.5 px-2 rounded-md text-center transition-all cursor-pointer ${
                  isActive
                    ? 'bg-accent text-txt-inverse shadow-sm'
                    : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
                }`}
              >
                <div className="text-xs font-bold leading-tight">{label}</div>
                <div
                  className={`text-[9px] ${isActive ? 'text-txt-inverse/80' : 'text-txt-muted'} mt-0.5`}
                >
                  {desc}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* WATERMARK */}
      <div className="pt-1 border-t border-border-sub">
        <div className="flex items-center justify-between py-1">
          <div className="flex items-center gap-2">
            <Sparkles className="w-3.5 h-3.5 text-accent" />
            <div>
              <div className="text-xs font-medium text-txt-primary">Watermark</div>
              <div className="text-[10px] text-txt-muted">Include FX Freeplay platform badge</div>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={config.includeWatermark}
            onClick={() => onChange({ includeWatermark: !config.includeWatermark })}
            className={`w-9 h-5 rounded-full relative cursor-pointer transition-colors duration-200 ${
              config.includeWatermark
                ? 'bg-accent'
                : 'bg-surface-elevated border border-border-def'
            }`}
          >
            <div
              className={`w-4 h-4 rounded-full absolute top-[1px] left-[2px] transition-transform duration-200 ${
                config.includeWatermark ? 'bg-white translate-x-[16px]' : 'bg-txt-muted translate-x-0'
              }`}
            />
          </button>
        </div>
      </div>
    </div>
  );
};

interface VideoSettingsViewProps {
  config: VideoConfig;
  onChange: (patch: Partial<VideoConfig>) => void;
}

export const VideoSettingsView: React.FC<VideoSettingsViewProps> = ({
  config,
  onChange,
}) => {
  return (
    <div className="space-y-5 select-none text-left">
      {/* RECORDING AREA */}
      <div>
        <div className="text-[10px] font-bold uppercase tracking-wider text-txt-muted mb-2">
          Recording Area
        </div>
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => onChange({ areaMode: 'canvas' })}
            className={`flex flex-col items-start p-2.5 rounded-lg border text-left transition-all cursor-pointer ${
              config.areaMode === 'canvas'
                ? 'bg-accent-muted border-accent/60 text-txt-primary ring-1 ring-accent/30 shadow-xs'
                : 'bg-surface hover:bg-surface-hover border-border-sub text-txt-muted hover:text-txt-primary'
            }`}
          >
            <LayoutGrid
              className={`w-4 h-4 mb-1.5 ${
                config.areaMode === 'canvas' ? 'text-accent' : 'text-txt-muted'
              }`}
            />
            <div className="text-xs font-semibold leading-tight">Chart Canvas</div>
            <div className="text-[10px] text-txt-muted mt-0.5">Single chart or workspace</div>
          </button>

          <button
            type="button"
            onClick={() => onChange({ areaMode: 'custom' })}
            className={`flex flex-col items-start p-2.5 rounded-lg border text-left transition-all cursor-pointer ${
              config.areaMode === 'custom'
                ? 'bg-accent-muted border-accent/60 text-txt-primary ring-1 ring-accent/30 shadow-xs'
                : 'bg-surface hover:bg-surface-hover border-border-sub text-txt-muted hover:text-txt-primary'
            }`}
          >
            <Crop
              className={`w-4 h-4 mb-1.5 ${
                config.areaMode === 'custom' ? 'text-accent' : 'text-txt-muted'
              }`}
            />
            <div className="text-xs font-semibold leading-tight">Custom Region</div>
            <div className="text-[10px] text-txt-muted mt-0.5">Inside workspace</div>
          </button>
        </div>
      </div>

      {/* CONTAINER FORMAT & RESOLUTION */}
      <div className="grid grid-cols-2 gap-3">
        <div>
          <div className="text-[10px] font-bold uppercase tracking-wider text-txt-muted mb-2">
            Container Format
          </div>
          <div className="grid grid-cols-2 gap-1.5 p-1 bg-app-bg rounded-lg border border-border-sub">
            {(['webm', 'mp4'] as const).map((fmt) => {
              const isActive = config.format === fmt;
              return (
                <button
                  key={fmt}
                  type="button"
                  onClick={() => onChange({ format: fmt })}
                  className={`py-1.5 px-3 rounded-md text-xs font-semibold uppercase tracking-wider transition-all cursor-pointer ${
                    isActive
                      ? 'bg-accent text-txt-inverse shadow-sm'
                      : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
                  }`}
                >
                  {fmt}
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <div className="text-[10px] font-bold uppercase tracking-wider text-txt-muted mb-2">
            Resolution
          </div>
          <div className="grid grid-cols-3 gap-1 p-1 bg-app-bg rounded-lg border border-border-sub">
            {(['720p', '1080p', '4k'] as const).map((res) => {
              const isActive = config.resolution === res;
              return (
                <button
                  key={res}
                  type="button"
                  onClick={() => onChange({ resolution: res })}
                  className={`py-1.5 px-1.5 rounded-md text-xs font-semibold uppercase tracking-wider transition-all text-center cursor-pointer ${
                    isActive
                      ? 'bg-accent text-txt-inverse shadow-sm'
                      : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
                  }`}
                >
                  {res}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* FRAME RATE & QUALITY PRESET */}
      <div className="grid grid-cols-2 gap-3">
        <div>
          <div className="text-[10px] font-bold uppercase tracking-wider text-txt-muted mb-2">
            Frame Rate
          </div>
          <div className="grid grid-cols-2 gap-1.5 p-1 bg-app-bg rounded-lg border border-border-sub">
            {([30, 60] as const).map((fps) => {
              const isActive = config.fps === fps;
              return (
                <button
                  key={fps}
                  type="button"
                  onClick={() => onChange({ fps })}
                  className={`py-1.5 px-3 rounded-md text-xs font-semibold transition-all cursor-pointer ${
                    isActive
                      ? 'bg-accent text-txt-inverse shadow-sm'
                      : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
                  }`}
                >
                  {fps} FPS
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <div className="text-[10px] font-bold uppercase tracking-wider text-txt-muted mb-2">
            Quality Preset
          </div>
          <div className="grid grid-cols-3 gap-1 p-1 bg-app-bg rounded-lg border border-border-sub">
            {(['standard', 'high', 'ultra'] as const).map((q) => {
              const isActive = config.quality === q;
              return (
                <button
                  key={q}
                  type="button"
                  onClick={() => onChange({ quality: q })}
                  className={`py-1.5 px-1.5 rounded-md text-xs font-semibold capitalize transition-all text-center cursor-pointer ${
                    isActive
                      ? 'bg-accent text-txt-inverse shadow-sm'
                      : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
                  }`}
                >
                  {q}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* START COUNTDOWN */}
      <div>
        <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-txt-muted mb-2">
          <Clock className="w-3 h-3" />
          <span>Start Countdown</span>
        </div>
        <div className="grid grid-cols-3 gap-1.5 p-1 bg-app-bg rounded-lg border border-border-sub">
          {(
            [
              { val: 0, label: 'Instant (0s)' },
              { val: 3, label: '3 Seconds' },
              { val: 5, label: '5 Seconds' },
            ] as const
          ).map(({ val, label }) => {
            const isActive = config.countdownSeconds === val;
            return (
              <button
                key={val}
                type="button"
                onClick={() => onChange({ countdownSeconds: val })}
                className={`py-1.5 px-2 rounded-md text-xs font-semibold transition-all text-center cursor-pointer ${
                  isActive
                    ? 'bg-accent text-txt-inverse shadow-sm'
                    : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      {/* MICROPHONE AUDIO */}
      <div className="pt-2 border-t border-border-sub">
        <div className="flex items-center justify-between py-1">
          <div className="flex items-center gap-2">
            <Mic
              className={`w-4 h-4 ${
                config.includeMicrophone ? 'text-status-success' : 'text-txt-muted'
              }`}
            />
            <div>
              <div className="text-xs font-medium text-txt-primary">Microphone Audio</div>
              <div className="text-[10px] text-txt-muted">
                Record voice commentary during capture
              </div>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={config.includeMicrophone}
            onClick={() => onChange({ includeMicrophone: !config.includeMicrophone })}
            className={`w-9 h-5 rounded-full relative cursor-pointer transition-colors duration-200 ${
              config.includeMicrophone
                ? 'bg-accent'
                : 'bg-surface-elevated border border-border-def'
            }`}
          >
            <div
              className={`w-4 h-4 rounded-full absolute top-[1px] left-[2px] transition-transform duration-200 ${
                config.includeMicrophone ? 'bg-white translate-x-[16px]' : 'bg-txt-muted translate-x-0'
              }`}
            />
          </button>
        </div>
      </div>
    </div>
  );
};

interface CaptureSettingsTabProps {
  settings: CaptureSettingsState;
  onChange: (next: CaptureSettingsState) => void;
}

export const CaptureSettingsTab: React.FC<CaptureSettingsTabProps> = ({
  settings,
  onChange,
}) => {
  const [activeSubTab, setActiveSubTab] = useState<'screenshot' | 'video'>('screenshot');
  const [resetFeedback, setResetFeedback] = useState(false);

  const handleReset = () => {
    onChange(DEFAULT_CAPTURE_SETTINGS);
    setResetFeedback(true);
    setTimeout(() => setResetFeedback(false), 2500);
  };

  const toggleRemember = (key: keyof CaptureRememberState) => {
    onChange({
      ...settings,
      rememberSettings: {
        ...settings.rememberSettings,
        [key]: !settings.rememberSettings[key],
      },
    });
  };

  return (
    <div className="flex flex-col gap-5 select-none text-xs text-txt-secondary pb-4">
      <div className="flex items-center justify-between border-b border-border-sub pb-3">
        <div>
          <h3 className="text-sm font-semibold text-txt-primary">Capture &amp; Recording</h3>
          <p className="text-[11px] text-txt-muted mt-0.5">
            Configure defaults and independent remember rules for each capture mode.
          </p>
        </div>
        <button
          type="button"
          onClick={handleReset}
          className="px-3 py-1.5 text-xs font-semibold text-txt-muted hover:text-txt-primary hover:bg-surface-hover border border-border-def rounded-lg flex items-center gap-1.5 cursor-pointer transition-all active:scale-95 flex-shrink-0"
        >
          {resetFeedback ? (
            <>
              <Check className="w-3.5 h-3.5 text-status-success" />
              <span className="text-status-success font-bold">Defaults Restored</span>
            </>
          ) : (
            <>
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset All Defaults</span>
            </>
          )}
        </button>
      </div>

      {/* Sub-Tab Segmented Switcher */}
      <div className="flex items-center p-1 bg-surface border border-border-sub rounded-xl gap-1">
        <button
          type="button"
          onClick={() => setActiveSubTab('screenshot')}
          className={`flex-1 flex items-center justify-center gap-2 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
            activeSubTab === 'screenshot'
              ? 'bg-modal-bg text-txt-primary shadow-xs border border-border-def font-bold'
              : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover/50'
          }`}
        >
          <Camera className="w-3.5 h-3.5" />
          <span>Screenshot</span>
          {settings.rememberSettings.screenshot && (
            <span className="w-1.5 h-1.5 rounded-full bg-accent" title="Remember settings active" />
          )}
        </button>

        <button
          type="button"
          onClick={() => setActiveSubTab('video')}
          className={`flex-1 flex items-center justify-center gap-2 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
            activeSubTab === 'video'
              ? 'bg-modal-bg text-txt-primary shadow-xs border border-border-def font-bold'
              : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover/50'
          }`}
        >
          <Video className="w-3.5 h-3.5" />
          <span>Video</span>
          {settings.rememberSettings.video && (
            <span className="w-1.5 h-1.5 rounded-full bg-accent" title="Remember settings active" />
          )}
        </button>
      </div>

      {/* Remember Toggle for Active Mode */}
      <div className="flex items-center justify-between bg-surface p-3 rounded-lg border border-border-sub">
        <div className="flex items-center gap-2">
          <Bookmark
            className={`w-4 h-4 ${
              settings.rememberSettings[activeSubTab] ? 'text-accent' : 'text-txt-muted'
            }`}
          />
          <div>
            <div className="font-semibold text-txt-primary">
              Remember {activeSubTab === 'screenshot' ? 'Screenshot' : 'Video'} Settings
            </div>
            <div className="text-[10.5px] text-txt-muted">
              {activeSubTab === 'screenshot'
                ? 'Show quick destination submenu instead of configuration modal'
                : 'Skip video configuration modal when starting a recording'}
            </div>
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={settings.rememberSettings[activeSubTab]}
          onClick={() => toggleRemember(activeSubTab)}
          className={`w-9 h-5 rounded-full transition-colors duration-200 relative flex-shrink-0 cursor-pointer ${
            settings.rememberSettings[activeSubTab]
              ? 'bg-accent'
              : 'bg-surface-elevated border border-border-def'
          }`}
        >
          <span
            className={`block w-3.5 h-3.5 rounded-full bg-txt-inverse transition-transform duration-200 shadow-sm ${
              settings.rememberSettings[activeSubTab] ? 'translate-x-[18px]' : 'translate-x-[3px]'
            }`}
          />
        </button>
      </div>

      {activeSubTab === 'screenshot' ? (
        <ScreenshotSettingsView
          config={settings.screenshotConfig}
          onChange={(patch) =>
            onChange({
              ...settings,
              screenshotConfig: { ...settings.screenshotConfig, ...patch },
            })
          }
        />
      ) : (
        <VideoSettingsView
          config={settings.videoConfig}
          onChange={(patch) =>
            onChange({
              ...settings,
              videoConfig: { ...settings.videoConfig, ...patch },
            })
          }
        />
      )}

      <MediaSaveLocationsSection
        saveDirectories={settings.saveDirectories}
        onChange={(nextDirs) =>
          onChange({
            ...settings,
            saveDirectories: nextDirs,
          })
        }
      />
    </div>
  );
};

interface MediaSaveLocationsSectionProps {
  saveDirectories?: {
    screenshot?: string | null;
    video?: string | null;
    gif?: string | null;
  };
  onChange: (next: {
    screenshot?: string | null;
    video?: string | null;
    gif?: string | null;
  }) => void;
}

const MediaSaveLocationsSection: React.FC<MediaSaveLocationsSectionProps> = ({
  saveDirectories,
  onChange,
}) => {
  const [defaultDirs, setDefaultDirs] = useState<{
    screenshots: string;
    videos: string;
    gifs: string;
  }>({
    screenshots: 'Documents/FXFreeplay/Screenshots',
    videos: 'Documents/FXFreeplay/Videos',
    gifs: 'Documents/FXFreeplay/GIFs',
  });

  React.useEffect(() => {
    const captureApi = typeof window !== 'undefined' ? window.electronAPI?.capture : undefined;
    if (captureApi && typeof captureApi.getDefaultDirs === 'function') {
      void captureApi.getDefaultDirs().then((dirs) => {
        if (dirs) setDefaultDirs(dirs);
      }).catch(() => {});
    }
  }, []);

  const rows: Array<{
    key: 'screenshot' | 'video' | 'gif';
    label: string;
    defaultPath: string;
  }> = [
    { key: 'screenshot', label: 'Screenshots Folder', defaultPath: defaultDirs.screenshots },
    { key: 'video', label: 'Videos Folder', defaultPath: defaultDirs.videos },
    { key: 'gif', label: 'GIFs Folder', defaultPath: defaultDirs.gifs },
  ];

  const handleBrowse = async (key: 'screenshot' | 'video' | 'gif', currentOrDefault: string) => {
    const captureApi = typeof window !== 'undefined' ? window.electronAPI?.capture : undefined;
    if (!captureApi || typeof captureApi.pickDirectory !== 'function') return;
    const res = await captureApi.pickDirectory(currentOrDefault);
    if (!res.canceled && res.path) {
      onChange({
        ...saveDirectories,
        [key]: res.path,
      });
    }
  };

  return (
    <div className="p-3.5 rounded-xl bg-surface border border-border-sub flex flex-col gap-3">
      <div>
        <div className="text-xs font-semibold text-txt-primary">Save Locations</div>
        <div className="text-[11px] text-txt-muted mt-0.5">
          Choose where downloaded screenshots, videos, and GIFs are saved.
        </div>
      </div>

      <div className="flex flex-col gap-2.5">
        {rows.map((row) => {
          const customPath = saveDirectories?.[row.key] ?? null;
          const displayPath = customPath || row.defaultPath;
          return (
            <div key={row.key} className="flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-txt-secondary">{row.label}</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleBrowse(row.key, displayPath)}
                    className="px-2 py-0.5 rounded-md border border-border-def bg-surface-elevated hover:bg-surface-hover text-[11px] font-medium text-txt-primary cursor-pointer transition-colors"
                  >
                    Browse
                  </button>
                  {customPath && (
                    <button
                      type="button"
                      onClick={() =>
                        onChange({
                          ...saveDirectories,
                          [row.key]: null,
                        })
                      }
                      className="px-2 py-0.5 rounded-md border border-border-def bg-app-bg hover:bg-surface-hover text-[11px] font-medium text-txt-muted hover:text-txt-primary cursor-pointer transition-colors"
                    >
                      Reset
                    </button>
                  )}
                </div>
              </div>
              <div
                className="px-2.5 py-1.5 rounded-lg bg-app-bg border border-border-sub text-[11px] font-mono text-txt-muted truncate"
                title={displayPath}
              >
                {displayPath}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};
