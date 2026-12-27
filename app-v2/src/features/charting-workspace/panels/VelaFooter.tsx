import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  Clock,
  Code2,
  Pause,
  Play,
  Scissors,
  Search,
  X,
} from 'lucide-react';
import { calculateSpeedSteps, getClosestStepIndex } from '../state/replayUtils';
import {
  resolveStepTimeframeInfo,
  type StepIntervalCoverageResult,
} from '../state/replayStepInterval';
import {
  TIMEZONE_OPTIONS,
  findTimezoneOption,
  formatTimestampInTimezone,
} from '../state/timezones';
import { ReplayDateTimePickerModal } from './ReplayDateTimePickerModal';

interface VelaFooterProps {
  timezone: string;
  timeFormat: '12h' | '24h';
  activeSymbol: string | null;
  activeTimeframe: string;
  isReplayMode: boolean;
  isReplayPlaying?: boolean;
  isSelectingCutPoint: boolean;
  replaySpeed: number;
  replayMaxDuration: number;
  replayMinDuration: number;
  replayAutoShift: boolean;
  replayTimestamp: number | null;
  onChangeTimezone: (tz: string) => void;
  onToggleReplayMode: () => void;
  onTogglePlayPause?: () => void;
  onStepForward?: () => void;
  onStepBackward?: () => void;
  onToggleCutPoint: () => void;
  onChangeReplaySpeed: (speed: number) => void;
  onToggleAutoShift: () => void;
  onSelectReplayTimestamp: (ts: number) => void;
  onReplayActionNotice: (action: string) => void;
  dataMinTimestamp?: number | null;
  dataMaxTimestamp?: number | null;
  hasReplayData?: boolean;
  datasetCandles?: ReadonlyArray<{ open_time_ms?: number; time?: number }> | null;
  stepIntervalOptions?: readonly StepIntervalCoverageResult[];
  selectedStepInterval?: string;
  onSelectStepInterval?: (canonicalTimeframe: string) => void;
  isSingleChartLayout?: boolean;
  isPineEditorOpen?: boolean;
  onTogglePineEditor?: () => void;
}

export const VelaFooter: React.FC<VelaFooterProps> = ({
  timezone,
  timeFormat,
  activeSymbol,
  activeTimeframe,
  isReplayMode,
  isReplayPlaying = false,
  isSelectingCutPoint,
  replaySpeed,
  replayMaxDuration,
  replayMinDuration,
  replayAutoShift = true,
  replayTimestamp,
  onChangeTimezone,
  onToggleReplayMode,
  onTogglePlayPause,
  onStepForward,
  onStepBackward,
  onToggleCutPoint,
  onChangeReplaySpeed,
  onToggleAutoShift,
  onSelectReplayTimestamp,
  onReplayActionNotice: _onReplayActionNotice,
  dataMinTimestamp = null,
  dataMaxTimestamp = null,
  hasReplayData = false,
  datasetCandles = null,
  stepIntervalOptions,
  selectedStepInterval,
  onSelectStepInterval,
  isSingleChartLayout = true,
  isPineEditorOpen = false,
  onTogglePineEditor,
}) => {
  // Timezone dropdown state + fixed coordinates so it is never clipped by footer/panels
  const [isTzOpen, setIsTzOpen] = useState(false);
  const [tzQuery, setTzQuery] = useState('');
  const [tzCoords, setTzCoords] = useState<{ bottom: number; left: number }>({
    bottom: 54,
    left: 16,
  });
  const tzTriggerRef = useRef<HTMLButtonElement>(null);
  const tzMenuRef = useRef<HTMLDivElement>(null);
  const tzSearchRef = useRef<HTMLInputElement>(null);

  // Replay Date/Time Picker state
  const [isDatePickerOpen, setIsDatePickerOpen] = useState(false);
  const datePickerBtnRef = useRef<HTMLDivElement>(null);

  // Step Interval popover state + fixed coordinates
  const [isStepOpen, setIsStepOpen] = useState(false);
  const [stepCoords, setStepCoords] = useState<{ bottom: number; left: number }>({
    bottom: 54,
    left: 240,
  });
  const stepTriggerRef = useRef<HTMLButtonElement>(null);
  const stepMenuRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (!isStepOpen) return;
    const updatePos = () => {
      const btn = stepTriggerRef.current;
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      setStepCoords({
        bottom: Math.max(52, window.innerHeight - rect.top + 8),
        left: Math.max(8, Math.min(window.innerWidth - 168, rect.left)),
      });
    };
    updatePos();
    window.addEventListener('resize', updatePos);
    return () => window.removeEventListener('resize', updatePos);
  }, [isStepOpen]);

  useEffect(() => {
    if (!isStepOpen) return;
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        stepMenuRef.current &&
        !stepMenuRef.current.contains(target) &&
        stepTriggerRef.current &&
        !stepTriggerRef.current.contains(target)
      ) {
        setIsStepOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsStepOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleKey);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleKey);
    };
  }, [isStepOpen]);

  const resolvedChartTfInfo = useMemo(
    () => resolveStepTimeframeInfo(activeTimeframe),
    [activeTimeframe]
  );

  const effectiveStepOptions = useMemo<readonly StepIntervalCoverageResult[]>(() => {
    if (stepIntervalOptions && stepIntervalOptions.length > 0) {
      return stepIntervalOptions;
    }
    const id = resolvedChartTfInfo?.canonicalId ?? activeTimeframe;
    const label = resolvedChartTfInfo?.label ?? activeTimeframe;
    const durationMs = resolvedChartTfInfo?.durationMs ?? 0;
    return [
      {
        canonicalId: id,
        label,
        durationMs,
        stored: true,
        covered: true,
        verificationLevel: 'self',
        reason: null,
        detail: null,
      },
    ];
  }, [stepIntervalOptions, resolvedChartTfInfo, activeTimeframe]);

  const activeStepOption = useMemo(() => {
    const targetId = selectedStepInterval ?? resolvedChartTfInfo?.canonicalId ?? activeTimeframe;
    return (
      effectiveStepOptions.find((opt) => opt.canonicalId === targetId) ??
      effectiveStepOptions[effectiveStepOptions.length - 1]
    );
  }, [effectiveStepOptions, selectedStepInterval, resolvedChartTfInfo, activeTimeframe]);

  const selectedTzOption = useMemo(() => findTimezoneOption(timezone), [timezone]);

  const filteredTimezones = useMemo(() => {
    const q = tzQuery.trim().toLowerCase();
    if (!q) return TIMEZONE_OPTIONS;
    return TIMEZONE_OPTIONS.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) || opt.value.toLowerCase().includes(q)
    );
  }, [tzQuery]);

  useLayoutEffect(() => {
    if (!isTzOpen) return;
    const updatePos = () => {
      const btn = tzTriggerRef.current;
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      setTzCoords({
        bottom: Math.max(52, window.innerHeight - rect.top + 8),
        left: Math.max(8, Math.min(window.innerWidth - 310, rect.left)),
      });
    };
    updatePos();
    window.addEventListener('resize', updatePos);
    return () => window.removeEventListener('resize', updatePos);
  }, [isTzOpen]);

  useEffect(() => {
    if (!isTzOpen) return;
    const focusTimer = window.setTimeout(() => tzSearchRef.current?.focus(), 30);
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        tzMenuRef.current &&
        !tzMenuRef.current.contains(target) &&
        tzTriggerRef.current &&
        !tzTriggerRef.current.contains(target)
      ) {
        setIsTzOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsTzOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleKey);
    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleKey);
    };
  }, [isTzOpen]);

  const speedSteps = useMemo(
    () => calculateSpeedSteps(replayMaxDuration, replayMinDuration, 10),
    [replayMaxDuration, replayMinDuration]
  );
  const activeSpeedIdx = getClosestStepIndex(speedSteps, replaySpeed);

  const renderTimezonePicker = () => (
    <div className="flex items-center gap-2 flex-shrink-0">
      <span className="text-[10px] text-txt-muted uppercase font-bold tracking-wider hidden sm:inline">
        Timezone:
      </span>
      <button
        ref={tzTriggerRef}
        type="button"
        aria-label="Timezone selector"
        aria-expanded={isTzOpen}
        aria-haspopup="listbox"
        onClick={() => {
          setTzQuery('');
          setIsTzOpen((prev) => !prev);
        }}
        className="h-7 flex items-center gap-1.5 bg-app-bg hover:bg-surface-elevated border border-border-sub hover:border-border-def focus:border-accent rounded-lg px-2.5 text-[10px] text-txt-secondary font-bold transition-all cursor-pointer uppercase tracking-wider"
        title={`Selected Timezone: ${selectedTzOption.label}`}
      >
        <span className="truncate max-w-[160px]">{selectedTzOption.label}</span>
        <ChevronDown
          className={`w-3 h-3 text-txt-muted transition-transform duration-200 flex-shrink-0 ${
            isTzOpen ? 'rotate-180 text-txt-primary' : ''
          }`}
        />
      </button>

      {isTzOpen && (
        <div
          ref={tzMenuRef}
          role="listbox"
          aria-label="Supported IANA Timezones"
          style={{
            position: 'fixed',
            bottom: `${tzCoords.bottom}px`,
            left: `${tzCoords.left}px`,
          }}
          className="w-[300px] max-w-[calc(100vw-16px)] max-h-[380px] bg-surface border border-border-def rounded-xl shadow-2xl z-50 flex flex-col overflow-hidden select-none"
        >
          {/* Search Bar for 400+ IANA Zones */}
          <div className="p-2 border-b border-border-sub bg-app-bg/50 flex-shrink-0">
            <div className="relative flex items-center">
              <Search className="w-3.5 h-3.5 text-txt-muted absolute left-2.5 pointer-events-none" />
              <input
                ref={tzSearchRef}
                type="text"
                value={tzQuery}
                onChange={(e) => setTzQuery(e.target.value)}
                placeholder="Search IANA timezone (e.g. America/New_York)..."
                className="w-full h-7 bg-surface border border-border-def focus:border-accent rounded-lg pl-8 pr-7 text-[11px] text-txt-primary placeholder:text-txt-muted outline-none"
              />
              {tzQuery && (
                <button
                  type="button"
                  onClick={() => setTzQuery('')}
                  className="absolute right-2 text-txt-muted hover:text-txt-primary cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-1 flex flex-col gap-0.5">
            {filteredTimezones.length === 0 ? (
              <div className="py-6 text-center text-[11px] text-txt-muted">
                No matching IANA timezone
              </div>
            ) : (
              filteredTimezones.map((opt) => {
                const isSelected = selectedTzOption.value === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onClick={() => {
                      onChangeTimezone(opt.value);
                      setIsTzOpen(false);
                    }}
                    className={`w-full text-left px-3 py-1.5 text-xs rounded-lg transition-colors flex items-center justify-between gap-2 cursor-pointer ${
                      isSelected
                        ? 'bg-accent text-txt-inverse font-semibold shadow-xs'
                        : 'text-txt-secondary hover:text-txt-primary hover:bg-surface-hover'
                    }`}
                  >
                    <span className="truncate">{opt.label}</span>
                    {isSelected && <Check className="w-3.5 h-3.5 shrink-0" />}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );

  const formattedReplayTime = replayTimestamp
    ? formatTimestampInTimezone(replayTimestamp, timezone, timeFormat)
    : 'Click cut point to set start...';

  return (
    <footer className="h-12 min-h-12 w-full flex-shrink-0 bg-surface border-t border-border-def flex items-center justify-between px-4 gap-2 z-20 select-none">
      {/* Left: Timezone Picker - Always visible and functional */}
      {renderTimezonePicker()}

      {/* Center: Original Vela Bar Replay Controls when active */}
      {isReplayMode && (
        <div className="flex items-center gap-3 flex-shrink min-w-0 overflow-x-auto px-1">
          {/* Jump To / Scissors */}
          <button
            type="button"
            onClick={onToggleCutPoint}
            title="Jump to new cutpoint (Click on chart)"
            className={`p-1.5 rounded-lg border transition-all flex items-center gap-1.5 text-xs font-semibold cursor-pointer flex-shrink-0 ${
              isSelectingCutPoint
                ? 'bg-accent border-accent text-txt-inverse shadow-lg shadow-accent/15'
                : 'border-border-sub text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
            }`}
          >
            <Scissors className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Jump To</span>
          </button>

          <div className="w-px h-5 bg-border-sub flex-shrink-0" />

          {/* Step Backward | Circular Accent Play/Pause | Step Forward */}
          <div className="flex items-center gap-1.5 flex-shrink-0">
            <button
              type="button"
              onClick={onStepBackward}
              title="Step Backward (1 bar)"
              className="p-1.5 rounded-lg border border-transparent text-txt-muted hover:text-txt-primary hover:bg-surface-hover transition-all cursor-pointer flex-shrink-0"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={onTogglePlayPause}
              title={isReplayPlaying ? 'Pause Simulation' : 'Play Simulation'}
              className="p-2 rounded-full transition-all shadow-md cursor-pointer flex-shrink-0 bg-accent text-txt-inverse hover:bg-accent-hover shadow-accent/20"
            >
              {isReplayPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
            </button>

            <button
              type="button"
              onClick={onStepForward}
              title="Step Forward (1 bar)"
              className="p-1.5 rounded-lg border border-transparent text-txt-muted hover:text-txt-primary hover:bg-surface-hover transition-all cursor-pointer flex-shrink-0"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          <div className="w-px h-5 bg-border-sub flex-shrink-0" />

          {/* 10-step Logarithmic Speed Slider */}
          <div className="flex items-center gap-2 flex-shrink-0">
            <span className="text-[10px] uppercase font-bold text-txt-muted tracking-wider hidden sm:inline">
              Speed:
            </span>
            <input
              type="range"
              min="0"
              max={speedSteps.length - 1}
              step="1"
              value={activeSpeedIdx}
              onChange={(e) => {
                const idx = Number(e.target.value);
                onChangeReplaySpeed(speedSteps[idx] ?? 1.0);
              }}
              className="w-20 sm:w-28 h-1.5 bg-surface-elevated rounded-lg appearance-none cursor-pointer accent-accent focus:outline-none flex-shrink-0"
              title={`Playback speed: ${replaySpeed} seconds per bar`}
            />
            <span className="text-[11px] font-mono font-bold text-accent w-12 text-right flex-shrink-0">
              {replaySpeed}s/b
            </span>
          </div>

          <div className="w-px h-5 bg-border-sub flex-shrink-0" />

          {/* Step Interval Selector */}
          <div className="relative flex-shrink-0">
            <button
              ref={stepTriggerRef}
              type="button"
              data-testid="replay-step-interval-btn"
              aria-label="Step Interval selector"
              aria-expanded={isStepOpen}
              aria-haspopup="listbox"
              disabled={!isSingleChartLayout}
              onClick={() => {
                if (isSingleChartLayout) {
                  setIsStepOpen((prev) => !prev);
                }
              }}
              title={
                isSingleChartLayout
                  ? `Step Interval: ${activeStepOption?.label ?? activeTimeframe}`
                  : 'Step Interval applies to single-chart replay'
              }
              className={`h-7 px-2.5 rounded-lg border flex items-center gap-1.5 text-xs font-semibold flex-shrink-0 transition-colors ${
                !isSingleChartLayout
                  ? 'bg-app-bg border-border-sub text-txt-muted opacity-50 cursor-not-allowed'
                  : isStepOpen
                  ? 'bg-surface border-accent text-accent cursor-pointer'
                  : 'bg-app-bg hover:bg-surface border-border-sub hover:border-border-def text-txt-primary cursor-pointer'
              }`}
            >
              <span>{activeStepOption?.label ?? activeTimeframe}</span>
              <ChevronDown
                className={`w-3 h-3 text-txt-muted transition-transform duration-150 flex-shrink-0 ${
                  isStepOpen ? 'rotate-180 text-accent' : ''
                }`}
              />
            </button>

            {isStepOpen && isSingleChartLayout && (
              <div
                ref={stepMenuRef}
                role="listbox"
                aria-label="Step Interval options"
                data-testid="replay-step-interval-menu"
                style={{
                  position: 'fixed',
                  bottom: `${stepCoords.bottom}px`,
                  left: `${stepCoords.left}px`,
                }}
                className="min-w-[148px] bg-surface border border-border-def rounded-xl shadow-2xl z-50 p-1.5 flex flex-col gap-1 select-none"
              >
                <div className="px-2.5 pt-1 pb-0.5 text-[10px] font-bold uppercase tracking-wider text-txt-muted">
                  Step Interval
                </div>
                {effectiveStepOptions.map((opt) => {
                  const isSelected = activeStepOption?.canonicalId === opt.canonicalId;
                  const isDisabled = !opt.covered;
                  return (
                    <button
                      key={opt.canonicalId}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      aria-disabled={isDisabled}
                      disabled={isDisabled}
                      data-testid={`replay-step-interval-opt-${opt.canonicalId}`}
                      title={
                        isDisabled
                          ? opt.detail ?? `${opt.label} does not cover the current replay position`
                          : `Step using ${opt.label} candles`
                      }
                      onClick={() => {
                        if (isDisabled) return;
                        onSelectStepInterval?.(opt.canonicalId);
                        setIsStepOpen(false);
                      }}
                      className={`w-full px-3 py-1.5 rounded-lg text-xs text-center transition-colors flex items-center justify-center ${
                        isSelected
                          ? 'bg-accent text-txt-inverse font-semibold shadow-xs cursor-pointer'
                          : isDisabled
                          ? 'text-txt-muted opacity-40 cursor-not-allowed'
                          : 'text-txt-primary hover:bg-surface-hover font-medium cursor-pointer'
                      }`}
                    >
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          <div className="w-px h-5 bg-border-sub flex-shrink-0" />

          {/* Auto Shift */}
          <button
            type="button"
            onClick={onToggleAutoShift}
            title={
              replayAutoShift
                ? 'Auto Shift ON: Chart auto-centers on each new candle (Click to disable)'
                : 'Auto Shift OFF: Chart stays stationary as candles advance (Click to enable)'
            }
            className={`h-7 px-2.5 rounded-lg border flex items-center text-xs font-semibold flex-shrink-0 transition-colors ${
              replayAutoShift
                ? 'bg-accent/15 border-accent text-accent'
                : 'bg-app-bg hover:bg-surface border-border-sub text-txt-muted'
            }`}
          >
            <span className="hidden lg:inline">Auto Shift</span>
            <span className="lg:hidden">Auto</span>
          </button>

          {/* Date/Time Feedback Button + ReplayDateTimePickerModal */}
          <div className="relative flex-shrink-0" ref={datePickerBtnRef}>
            <button
              type="button"
              onClick={() => setIsDatePickerOpen((prev) => !prev)}
              className={`flex items-center gap-2 bg-app-bg hover:bg-surface border ${
                isDatePickerOpen
                  ? 'border-accent text-accent'
                  : 'border-border-sub hover:border-border-def'
              } focus:border-accent px-3 py-1 rounded-lg flex-shrink-0 cursor-pointer transition-all shadow-xs`}
              title="Click to jump to date & time"
            >
              <Clock className="w-3.5 h-3.5 text-accent flex-shrink-0" />
              <span className="text-[11px] font-mono font-semibold text-txt-primary tracking-wide whitespace-nowrap select-none">
                {formattedReplayTime}
              </span>
            </button>

            <ReplayDateTimePickerModal
              isOpen={isDatePickerOpen}
              onClose={() => setIsDatePickerOpen(false)}
              currentTimestamp={replayTimestamp}
              activeSymbol={activeSymbol}
              activeTimeframe={activeTimeframe}
              timezone={timezone}
              timeFormat={timeFormat}
              hasData={hasReplayData}
              minTimestamp={dataMinTimestamp}
              maxTimestamp={dataMaxTimestamp}
              candles={datasetCandles}
              onSelectTimestamp={onSelectReplayTimestamp}
              anchorRef={datePickerBtnRef}
            />
          </div>
        </div>
      )}

      {/* Right: Pine Editor + Replay Toggle */}
      <div className="flex items-center gap-3 flex-shrink-0 text-[10px] text-txt-muted uppercase tracking-wider font-semibold">
        {onTogglePineEditor && (
          <button
            type="button"
            onClick={onTogglePineEditor}
            data-testid="pine-editor-toggle"
            className={`flex items-center gap-1.5 px-2 py-1 rounded-md transition-colors duration-150 text-xs font-semibold normal-case tracking-normal cursor-pointer flex-shrink-0 ${
              isPineEditorOpen
                ? 'bg-accent/15 text-accent'
                : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
            }`}
            title="Toggle Pine Editor"
          >
            <Code2 className="w-3.5 h-3.5" />
            <span>Pine Editor</span>
          </button>
        )}

        {!isReplayMode && (
          <button
            type="button"
            onClick={onToggleReplayMode}
            className="flex items-center gap-1.5 text-txt-muted hover:text-txt-primary transition-colors duration-150 text-xs font-bold normal-case tracking-normal cursor-pointer flex-shrink-0"
            title="Bar Replay"
          >
            <ChevronsLeft className="w-4 h-4" />
            <span>Replay</span>
          </button>
        )}

        {isReplayMode && (
          <button
            type="button"
            onClick={onToggleReplayMode}
            className="flex items-center gap-1 px-3 py-1 rounded-lg border border-status-error/30 bg-status-error/10 text-status-error hover:bg-status-error/20 text-xs font-semibold normal-case tracking-normal transition-all cursor-pointer flex-shrink-0"
            title="Exit Replay"
          >
            <X className="w-3.5 h-3.5" />
            <span>Exit Replay</span>
          </button>
        )}
      </div>
    </footer>
  );
};
