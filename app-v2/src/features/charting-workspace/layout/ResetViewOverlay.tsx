import React from 'react';
import { Minus, Plus, ChevronLeft, ChevronRight, RotateCcw } from 'lucide-react';

export interface ResetViewOverlayProps {
  hasData: boolean;
  isVisible: boolean;
  isHoldingResetView: boolean;
  onResetPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => void;
  onResetPointerUp: () => void;
  onResetPointerLeave: () => void;
  onResetPointerCancel: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onPanLeft: () => void;
  onPanRight: () => void;
}

export const ResetViewOverlay: React.FC<ResetViewOverlayProps> = ({
  hasData,
  isVisible,
  isHoldingResetView,
  onResetPointerDown,
  onResetPointerUp,
  onResetPointerLeave,
  onResetPointerCancel,
  onZoomIn,
  onZoomOut,
  onPanLeft,
  onPanRight,
}) => {
  if (!hasData) return null;

  return (
    <div
      data-testid="chart-controls-group"
      className={`
        absolute bottom-5 left-1/2 -translate-x-1/2 z-20
        flex items-center gap-0.5 p-0.5
        bg-surface/90 hover:bg-surface
        border border-border-def hover:border-border-focus
        rounded-full
        backdrop-blur-md
        shadow-[0_4px_16px_rgba(0,0,0,0.15)]
        text-txt-secondary
        transition-all duration-200
        select-none
        ${isVisible || isHoldingResetView ? 'opacity-100 pointer-events-auto scale-100' : 'opacity-0 pointer-events-none scale-95'}
      `}
    >
      {/* Zoom Controls (Left Side) */}
      <div className="flex items-center gap-0.5">
        <button
          type="button"
          data-testid="chart-control-zoom-out"
          onClick={(e) => {
            e.stopPropagation();
            onZoomOut();
          }}
          title="Zoom out (−)"
          aria-label="Zoom out"
          className="w-6 h-6 rounded-full flex items-center justify-center hover:bg-surface-hover hover:text-txt-primary active:scale-90 transition-all cursor-pointer text-txt-secondary"
        >
          <Minus className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          data-testid="chart-control-zoom-in"
          onClick={(e) => {
            e.stopPropagation();
            onZoomIn();
          }}
          title="Zoom in (+)"
          aria-label="Zoom in"
          className="w-6 h-6 rounded-full flex items-center justify-center hover:bg-surface-hover hover:text-txt-primary active:scale-90 transition-all cursor-pointer text-txt-secondary"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Divider */}
      <div className="h-3.5 w-px bg-border-sub mx-0.5" />

      {/* Navigation & Reset Controls (Centre: Previous ‹, Reset View ↺, Next ›) */}
      <div className="flex items-center gap-0.5">
        {/* Previous Navigation (‹) */}
        <button
          type="button"
          data-testid="chart-control-pan-left"
          onClick={(e) => {
            e.stopPropagation();
            onPanLeft();
          }}
          title="Scroll left / Previous (‹)"
          aria-label="Scroll left"
          className="w-6 h-6 rounded-full flex items-center justify-center hover:bg-surface-hover hover:text-txt-primary active:scale-90 transition-all cursor-pointer text-txt-secondary"
        >
          <ChevronLeft className="w-3.5 h-3.5" />
        </button>

        {/* Reset View Button (Centred in Control Group) */}
        <button
          type="button"
          data-testid="reset-view-button"
          onPointerDown={onResetPointerDown}
          onPointerUp={onResetPointerUp}
          onPointerLeave={onResetPointerLeave}
          onPointerCancel={onResetPointerCancel}
          title="Click to reset view • Hold 2s to set current last candle location as Reset View point"
          aria-label="Reset chart view"
          className={`
            relative overflow-hidden flex items-center justify-center
            w-6 h-6 rounded-full transition-all
            cursor-pointer active:scale-90
            ${
              isHoldingResetView
                ? 'bg-accent/20 text-accent border border-accent/60 shadow-[0_0_8px_rgba(99,102,241,0.3)]'
                : 'hover:bg-surface-hover hover:text-txt-primary text-txt-secondary'
            }
          `}
        >
          {/* Hold Visual Progress Indicator */}
          {isHoldingResetView && (
            <span
              className="absolute inset-0 bg-indigo-500/30 transition-all duration-[2000ms] ease-linear pointer-events-none"
              style={{ width: isHoldingResetView ? '100%' : '0%' }}
            />
          )}

          <RotateCcw
            className={`w-3.5 h-3.5 text-current relative z-10 ${
              isHoldingResetView ? 'animate-spin text-indigo-400' : ''
            }`}
          />
        </button>

        {/* Next Navigation (›) */}
        <button
          type="button"
          data-testid="chart-control-pan-right"
          onClick={(e) => {
            e.stopPropagation();
            onPanRight();
          }}
          title="Scroll right / Next (›)"
          aria-label="Scroll right"
          className="w-6 h-6 rounded-full flex items-center justify-center hover:bg-surface-hover hover:text-txt-primary active:scale-90 transition-all cursor-pointer text-txt-secondary"
        >
          <ChevronRight className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  );
};
