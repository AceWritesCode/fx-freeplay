import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { getChartSlotElements } from './engine/compositorUtils';
import type { VideoRecordingTarget } from './coordinator/useVideoCoordinator';

export interface SelectableChartMeta {
  readonly slotIndex: number;
  readonly symbol?: string;
  readonly timeframe?: string;
}

interface TargetResolution {
  readonly target: VideoRecordingTarget;
  readonly boundingRects: ReadonlyArray<{ top: number; left: number; width: number; height: number }>;
  readonly badgeLabel: string;
  readonly badgePosition: { top: number; left: number };
}

interface CanvasSelectionOverlayProps {
  isOpen: boolean;
  chartsMeta: ReadonlyArray<SelectableChartMeta>;
  onSelectTarget: (target: VideoRecordingTarget) => void;
  onCancel: () => void;
}

function resolveTargetAtPoint(
  clientX: number,
  clientY: number,
  chartsMeta: ReadonlyArray<SelectableChartMeta>
): TargetResolution | null {
  const slotEls = getChartSlotElements();
  if (slotEls.length === 0) return null;

  for (let i = 0; i < slotEls.length; i++) {
    const el = slotEls[i];
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) continue;
    if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) {
      const idxAttr = el.getAttribute('data-chart-slot-index');
      const slotIndex = idxAttr !== null && Number.isFinite(Number(idxAttr)) ? Number(idxAttr) : i;
      const meta = chartsMeta.find((m) => m.slotIndex === slotIndex) ?? chartsMeta[i];
      const parts = [`Chart ${slotIndex + 1}`];
      if (meta?.symbol) parts.push(meta.symbol);
      if (meta?.timeframe) parts.push(meta.timeframe.toUpperCase());

      return {
        target: {
          type: 'canvas',
          slotIndex,
          symbol: meta?.symbol,
          timeframe: meta?.timeframe,
        },
        boundingRects: [{ top: r.top, left: r.left, width: r.width, height: r.height }],
        badgeLabel: parts.join(' • '),
        badgePosition: { top: Math.max(12, r.top + 12), left: Math.max(12, r.left + 12) },
      };
    }
  }

  // Outside individual charts: highlight all charts (All Canvases)
  const rects = slotEls
    .map((el) => el.getBoundingClientRect())
    .filter((r) => r.width > 0 && r.height > 0)
    .map((r) => ({ top: r.top, left: r.left, width: r.width, height: r.height }));

  if (rects.length === 0) return null;
  const minTop = Math.min(...rects.map((r) => r.top));
  const minLeft = Math.min(...rects.map((r) => r.left));

  return {
    target: { type: 'workspace' },
    boundingRects: rects,
    badgeLabel: `All Canvases (${rects.length})`,
    badgePosition: { top: Math.max(12, minTop + 12), left: Math.max(12, minLeft + 12) },
  };
}

export const CanvasSelectionOverlay: React.FC<CanvasSelectionOverlayProps> = ({
  isOpen,
  chartsMeta,
  onSelectTarget,
  onCancel,
}) => {
  const [resolution, setResolution] = useState<TargetResolution | null>(null);
  const resolutionRef = useRef<TargetResolution | null>(null);
  const chartsMetaRef = useRef(chartsMeta);
  chartsMetaRef.current = chartsMeta;

  useEffect(() => {
    if (!isOpen || typeof window === 'undefined') return;
    const initial = resolveTargetAtPoint(
      window.innerWidth / 2,
      window.innerHeight / 2,
      chartsMetaRef.current
    );
    resolutionRef.current = initial;
    setResolution(initial);

    const originalCursor = document.body.style.cursor;
    document.body.style.cursor = 'crosshair';

    const handlePointerMove = (e: PointerEvent) => {
      const res = resolveTargetAtPoint(e.clientX, e.clientY, chartsMetaRef.current);
      if (res) {
        resolutionRef.current = res;
        setResolution(res);
      }
    };

    const handleClick = (e: MouseEvent) => {
      const targetEl = e.target instanceof Element ? e.target : null;
      if (targetEl?.closest('[data-capture-cancel]')) {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
        return;
      }

      e.preventDefault();
      e.stopPropagation();

      const current = resolutionRef.current;
      if (current) {
        onSelectTarget(current.target);
      } else {
        onCancel();
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }
    };

    window.addEventListener('pointermove', handlePointerMove, true);
    window.addEventListener('click', handleClick, true);
    window.addEventListener('keydown', handleKeyDown, true);

    return () => {
      document.body.style.cursor = originalCursor;
      window.removeEventListener('pointermove', handlePointerMove, true);
      window.removeEventListener('click', handleClick, true);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [isOpen, onSelectTarget, onCancel]);

  if (!isOpen || !resolution || typeof document === 'undefined') {
    return null;
  }

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Select Chart to Record"
      className="fixed inset-0 z-[99999] pointer-events-none select-none overflow-hidden"
    >
      <div className="fixed bottom-0 left-0 right-0 h-12 flex items-center justify-center pointer-events-none z-30 select-none">
        <div className="flex items-center gap-2.5 text-xs font-semibold text-accent bg-surface/95 px-4 py-1.5 rounded-full border border-border-def shadow-xl">
          <span className="w-1.5 h-1.5 rounded-full bg-accent animate-pulse" />
          <span>
            Click a chart to record • Click outside charts to record all canvases • Escape to cancel
          </span>
          <span className="text-txt-muted/60">•</span>
          <button
            type="button"
            data-capture-cancel="true"
            onClick={onCancel}
            title="Escape to cancel"
            className="pointer-events-auto px-2 py-0.5 rounded text-[11px] font-bold text-txt-muted hover:text-txt-primary hover:bg-surface-elevated transition-colors cursor-pointer border border-border-sub hover:border-border-def"
          >
            Cancel
          </button>
        </div>
      </div>

      {resolution.boundingRects.map((rect, idx) => (
        <div
          key={idx}
          style={{
            position: 'fixed',
            top: rect.top,
            left: rect.left,
            width: rect.width,
            height: rect.height,
          }}
          className="pointer-events-none border-2 border-accent bg-accent/15 rounded-lg shadow-xl shadow-accent/10 transition-all duration-100 ease-out z-40"
        >
          <div className="absolute top-0 left-0 w-3 h-3 border-t-2 border-l-2 border-accent rounded-tl" />
          <div className="absolute top-0 right-0 w-3 h-3 border-t-2 border-r-2 border-accent rounded-tr" />
          <div className="absolute bottom-0 left-0 w-3 h-3 border-b-2 border-l-2 border-accent rounded-bl" />
          <div className="absolute bottom-0 right-0 w-3 h-3 border-b-2 border-r-2 border-accent rounded-br" />
        </div>
      ))}

      <div
        style={{
          position: 'fixed',
          top: resolution.badgePosition.top,
          left: resolution.badgePosition.left,
        }}
        className="pointer-events-none z-50 flex items-center gap-2 px-3 py-1.5 rounded-lg bg-surface-elevated/95 border border-accent/80 shadow-2xl backdrop-blur-md text-xs font-bold text-accent"
      >
        <div className="w-2 h-2 rounded-full bg-accent animate-pulse" />
        <span>{resolution.badgeLabel}</span>
      </div>
    </div>,
    document.body
  );
};
