import React from 'react';
import type { AutoRefreshOverlayState } from '../state/refreshWorkflow.ts';

interface ChartAutoRefreshOverlayProps {
  state: AutoRefreshOverlayState;
}

/**
 * Translucent, blurred chart-surface overlay shown during automatic workspace-entry
 * refresh. Displays only three centered bouncing dots with no card chrome or labels.
 */
export const ChartAutoRefreshOverlay: React.FC<ChartAutoRefreshOverlayProps> = ({
  state,
}) => {
  if (!state.active) {
    return null;
  }

  const label = state.message || 'Checking for updates...';

  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      aria-label={label}
      data-testid="chart-auto-refresh-overlay"
      data-refresh-status={state.status}
      style={{
        position: 'absolute',
        inset: 0,
        zIndex: 40,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: 'rgba(10, 14, 23, 0.75)',
        backdropFilter: 'blur(12px)',
        WebkitBackdropFilter: 'blur(12px)',
        isolation: 'isolate',
        transform: 'translateZ(0)',
      }}
      className="select-none pointer-events-auto transition-opacity"
    >
      {/* Loading UI Bouncing Dots (prefers-reduced-motion respected via index.css) */}
      <div
        aria-hidden="true"
        data-testid="bouncing-dots-loader"
        className="flex items-center justify-center gap-2.5"
      >
        <span className="fx-bouncing-dot fx-bouncing-dot-1 w-3.5 h-3.5 rounded-full bg-accent shadow-[0_0_10px_rgba(99,102,241,0.55)]" />
        <span className="fx-bouncing-dot fx-bouncing-dot-2 w-3.5 h-3.5 rounded-full bg-indigo-400 shadow-[0_0_10px_rgba(129,140,248,0.5)]" />
        <span className="fx-bouncing-dot fx-bouncing-dot-3 w-3.5 h-3.5 rounded-full bg-accent shadow-[0_0_10px_rgba(99,102,241,0.55)]" />
      </div>
    </div>
  );
};
