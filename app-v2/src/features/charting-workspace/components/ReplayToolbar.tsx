import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, X } from 'lucide-react';
import { calculateSpeedSteps, getClosestStepIndex } from '../state/replayUtils';
import {
  resolveStepTimeframeInfo,
  type StepIntervalCoverageResult,
} from '../state/replayStepInterval';
import { formatTimestampInTimezone } from '../state/timezones';
import { ReplayDateTimePickerModal } from '../panels/ReplayDateTimePickerModal';
import {
  ReplayCutIcon,
  ReplayPauseIcon,
  ReplayPlayIcon,
  ReplayStepBackIcon,
  ReplayStepForwardIcon,
  ReplayStopIcon,
  TimeframeClockIcon,
} from './ToolIcons';

const STORAGE_KEY = 'fx_v2_replay_toolbar_state_v1';

export interface ReplayToolbarState {
  docked: boolean;
  position: { x: number; y: number };
}

const DEFAULT_POSITION = { x: 180, y: 12 };

export function loadReplayToolbarState(): ReplayToolbarState {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return { docked: false, position: DEFAULT_POSITION };
    }
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { docked: false, position: DEFAULT_POSITION };
    const parsed = JSON.parse(raw) as Partial<ReplayToolbarState>;
    const x =
      typeof parsed?.position?.x === 'number' && Number.isFinite(parsed.position.x)
        ? Math.max(8, parsed.position.x)
        : DEFAULT_POSITION.x;
    const y =
      typeof parsed?.position?.y === 'number' && Number.isFinite(parsed.position.y)
        ? Math.max(8, parsed.position.y)
        : DEFAULT_POSITION.y;
    return {
      docked: Boolean(parsed?.docked),
      position: { x, y },
    };
  } catch {
    return { docked: false, position: DEFAULT_POSITION };
  }
}

export function saveReplayToolbarState(state: ReplayToolbarState): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    }
  } catch {
    /* ignore storage failures */
  }
}

const TV_GRIP_ICON = (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 8 12"
    width="8"
    height="12"
    fill="currentColor"
    aria-hidden="true"
  >
    <rect width="2" height="2" rx="1" />
    <rect width="2" height="2" rx="1" y="5" />
    <rect width="2" height="2" rx="1" y="10" />
    <rect width="2" height="2" rx="1" x="6" />
    <rect width="2" height="2" rx="1" x="6" y="5" />
    <rect width="2" height="2" rx="1" x="6" y="10" />
  </svg>
);

export interface ReplayToolbarProps {
  variant: 'floating' | 'docked';
  position: { x: number; y: number };
  onChangePosition: (pos: { x: number; y: number }) => void;
  onDockChange: (docked: boolean, nextPos?: { x: number; y: number }) => void;
  onDockPreviewChange?: (isPreviewing: boolean) => void;
  containerEl?: HTMLElement | null;
  timezone: string;
  timeFormat: '12h' | '24h';
  activeSymbol: string | null;
  activeTimeframe: string;
  isReplayPlaying: boolean;
  isSelectingCutPoint: boolean;
  replaySpeed: number;
  replayMaxDuration: number;
  replayMinDuration: number;
  replayAutoShift: boolean;
  replayTimestamp: number | null;
  remainingBars?: number | null;
  dataMinTimestamp?: number | null;
  dataMaxTimestamp?: number | null;
  hasReplayData?: boolean;
  datasetCandles?: ReadonlyArray<{ open_time_ms?: number; time?: number }> | null;
  stepIntervalOptions?: readonly StepIntervalCoverageResult[];
  selectedStepInterval?: string;
  isSingleChartLayout?: boolean;
  onToggleReplayMode: () => void;
  onTogglePlayPause: () => void;
  onStepForward: () => void;
  onStepBackward: () => void;
  onToggleCutPoint: () => void;
  onChangeReplaySpeed: (speed: number) => void;
  onToggleAutoShift: () => void;
  onSelectReplayTimestamp: (ts: number) => void;
  onSelectStepInterval?: (canonicalTimeframe: string) => void;
}

export const ReplayToolbar: React.FC<ReplayToolbarProps> = ({
  variant,
  position,
  onChangePosition,
  onDockChange,
  onDockPreviewChange,
  containerEl = null,
  timezone,
  timeFormat,
  activeSymbol,
  activeTimeframe,
  isReplayPlaying,
  isSelectingCutPoint,
  replaySpeed,
  replayMaxDuration,
  replayMinDuration,
  replayAutoShift,
  replayTimestamp,
  remainingBars = null,
  dataMinTimestamp = null,
  dataMaxTimestamp = null,
  hasReplayData = false,
  datasetCandles = null,
  stepIntervalOptions,
  selectedStepInterval,
  isSingleChartLayout = true,
  onToggleReplayMode,
  onTogglePlayPause,
  onStepForward,
  onStepBackward,
  onToggleCutPoint,
  onChangeReplaySpeed,
  onToggleAutoShift,
  onSelectReplayTimestamp,
  onSelectStepInterval,
}) => {
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [isDatePickerOpen, setIsDatePickerOpen] = useState(false);
  const datePickerBtnRef = useRef<HTMLDivElement>(null);

  const [isStepOpen, setIsStepOpen] = useState(false);
  const [stepCoords, setStepCoords] = useState<{
    top?: number;
    bottom?: number;
    left: number;
  }>({ bottom: 54, left: 240 });
  const stepTriggerRef = useRef<HTMLButtonElement>(null);
  const stepMenuRef = useRef<HTMLDivElement>(null);

  const dragOriginRef = useRef<{
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    docking: boolean;
  } | null>(null);

  // Clamp floating toolbar inside container bounds on resize / mount.
  useLayoutEffect(() => {
    if (variant !== 'floating') return;
    const clampToContainer = () => {
      const el = toolbarRef.current;
      const parent = containerEl ?? el?.parentElement;
      if (!el || !parent) return;
      const pRect = parent.getBoundingClientRect();
      const eRect = el.getBoundingClientRect();
      const maxX = Math.max(8, pRect.width - eRect.width - 8);
      const maxY = Math.max(8, pRect.height - eRect.height - 8);
      const nextX = Math.max(8, Math.min(maxX, position.x));
      const nextY = Math.max(8, Math.min(maxY, position.y));
      if (nextX !== position.x || nextY !== position.y) {
        onChangePosition({ x: nextX, y: nextY });
      }
    };
    clampToContainer();
    window.addEventListener('resize', clampToContainer);
    return () => window.removeEventListener('resize', clampToContainer);
  }, [variant, containerEl, position.x, position.y, onChangePosition]);

  // Smart positioning for step interval dropdown (opens above when near bottom, below when near top).
  useLayoutEffect(() => {
    if (!isStepOpen) return;
    const updatePos = () => {
      const btn = stepTriggerRef.current;
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      const left = Math.max(8, Math.min(window.innerWidth - 160, rect.left));
      if (rect.top < 240) {
        setStepCoords({ top: rect.bottom + 8, left });
      } else {
        setStepCoords({ bottom: Math.max(44, window.innerHeight - rect.top + 8), left });
      }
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

  const speedSteps = useMemo(
    () => calculateSpeedSteps(replayMaxDuration, replayMinDuration, 10),
    [replayMaxDuration, replayMinDuration]
  );
  const activeSpeedIdx = getClosestStepIndex(speedSteps, replaySpeed);

  const formattedReplayTime = replayTimestamp
    ? formatTimestampInTimezone(replayTimestamp, timezone, timeFormat)
    : 'Select start bar…';

  // Floating drag (with snap-to-dock preview near bottom footer)
  const handleFloatingGripDown = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      const el = toolbarRef.current;
      const parent = containerEl ?? el?.parentElement ?? null;
      const startX = e.clientX;
      const startY = e.clientY;
      dragOriginRef.current = {
        startX,
        startY,
        origX: position.x,
        origY: position.y,
        docking: false,
      };

      const handleMove = (mv: MouseEvent) => {
        const origin = dragOriginRef.current;
        if (!origin) return;
        const dx = mv.clientX - origin.startX;
        const dy = mv.clientY - origin.startY;
        const pRect = parent?.getBoundingClientRect();
        const eRect = el?.getBoundingClientRect();
        const maxX = pRect && eRect ? Math.max(8, pRect.width - eRect.width - 8) : 9999;
        const maxY = pRect && eRect ? Math.max(8, pRect.height - eRect.height - 8) : 9999;
        const nextX = Math.max(8, Math.min(maxX, origin.origX + dx));
        const nextY = Math.max(8, Math.min(maxY, origin.origY + dy));

        // Snap zone: matches the bottom edge of the chart viewport container
        const dockThresholdY = pRect ? pRect.bottom - 38 : window.innerHeight - 74;
        const shouldDock = mv.clientY >= dockThresholdY;
        origin.docking = shouldDock;
        onDockPreviewChange?.(shouldDock);
        onChangePosition({ x: nextX, y: nextY });
      };

      const prevCursor = document.body.style.cursor;
      document.body.style.cursor = 'grabbing';

      const handleUp = () => {
        const origin = dragOriginRef.current;
        dragOriginRef.current = null;
        document.body.style.cursor = prevCursor;
        onDockPreviewChange?.(false);
        window.removeEventListener('mousemove', handleMove);
        window.removeEventListener('mouseup', handleUp);
        if (origin?.docking) {
          onDockChange(true);
        }
      };

      window.addEventListener('mousemove', handleMove);
      window.addEventListener('mouseup', handleUp);
    },
    [containerEl, onChangePosition, onDockChange, onDockPreviewChange, position.x, position.y]
  );

  // Docked drag upward to undock into floating toolbar while keeping it attached to cursor until released
  const handleDockedGripDown = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      const startY = e.clientY;
      const gripRect = e.currentTarget.getBoundingClientRect();
      const grabOffsetX = Math.max(4, Math.min(22, e.clientX - gripRect.left));
      const grabOffsetY = 19;
      let undocked = false;
      let shouldDockOnRelease = false;
      const prevCursor = document.body.style.cursor;
      document.body.style.cursor = 'grabbing';

      const computeFloatingPos = (clientX: number, clientY: number) => {
        const pRect = containerEl?.getBoundingClientRect();
        const floatingEl = document.querySelector<HTMLElement>('[data-testid="replay-toolbar-floating"]');
        const eRect = floatingEl?.getBoundingClientRect();
        const tbWidth = eRect && eRect.width > 0 ? eRect.width : Math.min(680, pRect ? pRect.width - 16 : 680);
        const tbHeight = eRect && eRect.height > 0 ? eRect.height : 40;
        const maxX = pRect ? Math.max(8, pRect.width - tbWidth - 8) : 9999;
        const maxY = pRect ? Math.max(8, pRect.height - tbHeight - 8) : 9999;
        const nextX = pRect
          ? Math.max(8, Math.min(maxX, clientX - pRect.left - (grabOffsetX + 4)))
          : Math.max(8, clientX - (grabOffsetX + 4));
        const nextY = pRect
          ? Math.max(8, Math.min(maxY, clientY - pRect.top - grabOffsetY))
          : Math.max(8, clientY - grabOffsetY);
        const dockThresholdY = pRect ? pRect.bottom - 38 : window.innerHeight - 74;
        return { nextX, nextY, shouldDock: clientY >= dockThresholdY };
      };

      const handleMove = (mv: MouseEvent) => {
        if (!undocked) {
          const dy = startY - mv.clientY;
          if (dy < 20) return;
          undocked = true;
          const { nextX, nextY } = computeFloatingPos(mv.clientX, mv.clientY);
          shouldDockOnRelease = false;
          onDockChange(false, { x: nextX, y: nextY });
          onDockPreviewChange?.(false);
          return;
        }
        const { nextX, nextY, shouldDock } = computeFloatingPos(mv.clientX, mv.clientY);
        shouldDockOnRelease = shouldDock;
        onDockPreviewChange?.(shouldDock);
        onChangePosition({ x: nextX, y: nextY });
      };

      const handleUp = () => {
        document.body.style.cursor = prevCursor;
        onDockPreviewChange?.(false);
        window.removeEventListener('mousemove', handleMove);
        window.removeEventListener('mouseup', handleUp);
        if (undocked && shouldDockOnRelease) {
          onDockChange(true);
        }
      };

      window.addEventListener('mousemove', handleMove);
      window.addEventListener('mouseup', handleUp);
    },
    [containerEl, onChangePosition, onDockChange, onDockPreviewChange]
  );

  const isDocked = variant === 'docked';

  const renderDatePickerButton = (compact: boolean) => (
    <div className="relative flex-shrink-0" ref={datePickerBtnRef}>
      <button
        type="button"
        onClick={() => setIsDatePickerOpen((prev) => !prev)}
        className={`flex items-center gap-1.5 px-2 rounded-[4px] border transition-colors cursor-pointer whitespace-nowrap ${
          compact
            ? `h-[28px] text-[11px] font-mono ${
                isDatePickerOpen
                  ? 'bg-accent/15 border-accent/40 text-accent'
                  : 'border-transparent hover:bg-surface-hover text-txt-primary'
              }`
            : `h-[26px] text-[11px] font-mono ${
                isDatePickerOpen
                  ? 'bg-accent/15 border-accent/40 text-accent'
                  : 'border-transparent hover:bg-surface-hover text-txt-primary'
              }`
        }`}
        title="Click to jump to date & time"
      >
        <TimeframeClockIcon className="w-[16px] h-[16px] text-accent flex-shrink-0" />
        <span className="font-semibold tracking-wide select-none">{formattedReplayTime}</span>
        {isDocked && typeof remainingBars === 'number' && remainingBars >= 0 && (
          <span className="text-[11px] font-sans font-normal text-txt-muted ml-1">
            · {remainingBars} {remainingBars === 1 ? 'bar' : 'bars'} left
          </span>
        )}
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
  );

  const renderControls = (compact: boolean) => (
    <div className="flex items-center gap-[2px] flex-shrink-0">
      {/* Jump To / Select bar */}
      <button
        type="button"
        onClick={onToggleCutPoint}
        title="Jump to new cutpoint (Click on chart)"
        aria-label="Select bar cutpoint"
        aria-pressed={isSelectingCutPoint}
        className={`h-[30px] px-2 rounded-[4px] flex items-center gap-1 text-xs font-medium transition-colors cursor-pointer flex-shrink-0 ${
          isSelectingCutPoint
            ? 'bg-accent/15 text-accent'
            : 'text-txt-primary hover:bg-surface-hover'
        }`}
      >
        <ReplayCutIcon className="w-[18px] h-[18px]" />
        <span className={compact ? 'hidden sm:inline' : ''}>Select bar</span>
      </button>

      <div className="h-4 w-px bg-border-sub mx-1 shrink-0" />

      {/* Step Back | Play/Pause | Step Forward */}
      <button
        type="button"
        onClick={onStepBackward}
        title="Step Backward (1 bar)"
        aria-label="Step Backward"
        className="h-[30px] w-[30px] rounded-[4px] flex items-center justify-center text-txt-primary hover:bg-surface-hover transition-colors cursor-pointer shrink-0"
      >
        <ReplayStepBackIcon className="w-[19px] h-[19px]" />
      </button>

      <button
        type="button"
        onClick={onTogglePlayPause}
        title={isReplayPlaying ? 'Pause Replay' : 'Play Replay'}
        aria-label={isReplayPlaying ? 'Pause Replay' : 'Play Replay'}
        className={`h-[30px] w-[30px] rounded-[4px] flex items-center justify-center transition-colors cursor-pointer shrink-0 ${
          isReplayPlaying
            ? 'bg-accent text-txt-inverse hover:bg-accent-hover'
            : 'text-accent hover:bg-accent/15'
        }`}
      >
        {isReplayPlaying ? (
          <ReplayPauseIcon className="w-[20px] h-[20px]" />
        ) : (
          <ReplayPlayIcon className="w-[20px] h-[20px]" />
        )}
      </button>

      <button
        type="button"
        onClick={onStepForward}
        title="Step Forward (1 bar)"
        aria-label="Step Forward"
        className="h-[30px] w-[30px] rounded-[4px] flex items-center justify-center text-txt-primary hover:bg-surface-hover transition-colors cursor-pointer shrink-0"
      >
        <ReplayStepForwardIcon className="w-[19px] h-[19px]" />
      </button>

      <div className="h-4 w-px bg-border-sub mx-1 shrink-0" />

      {/* Speed Slider */}
      <div className="flex items-center gap-1.5 px-1 flex-shrink-0">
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
          className="w-16 sm:w-20 h-1 bg-surface-elevated rounded-full appearance-none cursor-pointer accent-accent focus:outline-none flex-shrink-0"
          title={`Playback speed: ${replaySpeed} seconds per bar`}
        />
        <span className="text-[11px] font-mono font-semibold text-txt-muted w-[42px] text-right flex-shrink-0">
          {replaySpeed}s/b
        </span>
      </div>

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
          className={`h-[28px] px-2 rounded-[4px] flex items-center gap-1 text-xs font-semibold flex-shrink-0 transition-colors ${
            !isSingleChartLayout
              ? 'text-txt-muted opacity-45 cursor-not-allowed'
              : isStepOpen
              ? 'bg-accent/15 text-accent cursor-pointer'
              : 'text-txt-primary hover:bg-surface-hover cursor-pointer'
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
              ...(typeof stepCoords.top === 'number'
                ? { top: `${stepCoords.top}px` }
                : { bottom: `${stepCoords.bottom ?? 44}px` }),
              left: `${stepCoords.left}px`,
            }}
            className="min-w-[144px] bg-surface border border-border-def rounded-xl shadow-2xl z-50 p-1.5 flex flex-col gap-1 select-none"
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

      {/* Auto Shift */}
      <button
        type="button"
        onClick={onToggleAutoShift}
        title={
          replayAutoShift
            ? 'Auto Shift ON: Chart auto-centers on each new candle'
            : 'Auto Shift OFF: Chart stays stationary as candles advance'
        }
        aria-pressed={replayAutoShift}
        className={`h-[28px] px-2 rounded-[4px] flex items-center text-xs font-medium flex-shrink-0 transition-colors cursor-pointer ${
          replayAutoShift
            ? 'bg-accent/15 text-accent'
            : 'text-txt-muted hover:text-txt-primary hover:bg-surface-hover'
        }`}
      >
        <span className="hidden lg:inline">Auto Shift</span>
        <span className="lg:hidden">Auto</span>
      </button>

      {!isDocked && (
        <>
          <div className="h-4 w-px bg-border-sub mx-1 shrink-0" />
          {renderDatePickerButton(true)}
        </>
      )}

      <div className="h-4 w-px bg-border-sub mx-1 shrink-0" />

      {/* Exit Replay */}
      <button
        type="button"
        onClick={onToggleReplayMode}
        title="Exit Bar Replay"
        aria-label="Exit Bar Replay"
        className="h-[30px] px-2 rounded-[4px] flex items-center gap-1 text-xs font-medium text-txt-muted hover:text-status-error hover:bg-status-error/10 transition-colors cursor-pointer shrink-0"
      >
        {isDocked ? (
          <>
            <ReplayStopIcon className="w-[16px] h-[16px]" />
            <span className="hidden md:inline">Exit</span>
          </>
        ) : (
          <X className="w-3.5 h-3.5" />
        )}
      </button>
    </div>
  );

  if (isDocked) {
    return (
      <div
        ref={toolbarRef}
        data-testid="replay-toolbar-docked"
        className="h-9 min-h-9 w-full bg-surface border-t border-border-def grid grid-cols-[1fr_auto_1fr] items-center px-2 gap-2 z-20 select-none flex-shrink-0"
      >
        {/* Left: Undock grip + Replay timestamp / remaining bars */}
        <div className="flex items-center gap-1 min-w-0 justify-start">
          <div
            onMouseDown={handleDockedGripDown}
            className="w-[22px] h-[28px] flex items-center justify-center cursor-grab active:cursor-grabbing text-txt-muted/75 hover:text-txt-primary transition-colors shrink-0"
            title="Drag up to float Replay Toolbar"
            aria-label="Drag up to float Replay Toolbar"
          >
            {TV_GRIP_ICON}
          </div>
          {renderDatePickerButton(false)}
        </div>

        {/* Center: Replay Controls */}
        <div className="flex items-center justify-center overflow-x-auto no-scrollbar">
          {renderControls(false)}
        </div>

        {/* Right spacer to keep controls truly centered */}
        <div aria-hidden="true" className="min-w-0" />
      </div>
    );
  }

  return (
    <div
      ref={toolbarRef}
      data-testid="replay-toolbar-floating"
      style={{ left: `${position.x}px`, top: `${position.y}px` }}
      className="absolute z-20 flex items-center gap-[2px] px-1 py-[2px] rounded-[6px] bg-surface border border-border-def shadow-[0_2px_6px_rgba(0,0,0,0.14)] select-none max-w-[calc(100%-16px)] overflow-x-auto"
    >
      <div
        onMouseDown={handleFloatingGripDown}
        className="w-[22px] h-[34px] flex items-center justify-center cursor-grab active:cursor-grabbing text-txt-muted/75 hover:text-txt-primary transition-colors shrink-0"
        title="Drag Replay Toolbar (drag to bottom to dock)"
        aria-label="Drag Replay Toolbar"
      >
        {TV_GRIP_ICON}
      </div>
      {renderControls(true)}
    </div>
  );
};
