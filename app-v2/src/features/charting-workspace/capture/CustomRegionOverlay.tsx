import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Maximize2, Play, RotateCcw } from 'lucide-react';
import { getChartWorkspaceBounds, type DynamicCaptureRect } from './engine/compositorUtils';

interface CustomRegionOverlayProps {
  isSelecting: boolean;
  isRecordingLocked: boolean;
  lockedRect: DynamicCaptureRect | null;
  onStartRecording: (rect: DynamicCaptureRect) => void;
  onCancel: () => void;
}

export const CustomRegionOverlay: React.FC<CustomRegionOverlayProps> = ({
  isSelecting,
  isRecordingLocked,
  lockedRect,
  onStartRecording,
  onCancel,
}) => {
  const [rect, setRect] = useState<DynamicCaptureRect>(() => {
    const bounds = getChartWorkspaceBounds();
    const w = Math.min(800, Math.round(bounds.width * 0.8));
    const h = Math.min(500, Math.round(bounds.height * 0.7));
    const x = bounds.x + Math.max(0, Math.round((bounds.width - w) / 2));
    const y = bounds.y + Math.max(0, Math.round((bounds.height - h) / 2));
    return { x, y, width: Math.max(150, w), height: Math.max(100, h) };
  });

  useEffect(() => {
    if (!isSelecting) return;
    const bounds = getChartWorkspaceBounds();
    const w = Math.min(800, Math.round(bounds.width * 0.8));
    const h = Math.min(500, Math.round(bounds.height * 0.7));
    const x = bounds.x + Math.max(0, Math.round((bounds.width - w) / 2));
    const y = bounds.y + Math.max(0, Math.round((bounds.height - h) / 2));
    setRect({ x, y, width: Math.max(150, w), height: Math.max(100, h) });
  }, [isSelecting]);

  const dragActionRef = useRef<{
    type: 'move' | 'nw' | 'ne' | 'se' | 'sw' | 'n' | 's' | 'e' | 'w';
    startX: number;
    startY: number;
    initialRect: DynamicCaptureRect;
  } | null>(null);

  useEffect(() => {
    if (!isSelecting) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [isSelecting, onCancel]);

  const handlePointerDown = (
    e: React.PointerEvent,
    actionType: 'move' | 'nw' | 'ne' | 'se' | 'sw' | 'n' | 's' | 'e' | 'w'
  ) => {
    e.preventDefault();
    e.stopPropagation();
    dragActionRef.current = {
      type: actionType,
      startX: e.clientX,
      startY: e.clientY,
      initialRect: { ...rect },
    };

    const handlePointerMove = (ev: PointerEvent) => {
      if (!dragActionRef.current) return;
      const { type, startX, startY, initialRect } = dragActionRef.current;
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;

      let newX = initialRect.x;
      let newY = initialRect.y;
      let newW = initialRect.width;
      let newH = initialRect.height;
      const minW = 150;
      const minH = 100;

      const bounds = getChartWorkspaceBounds();
      const minX = bounds.x;
      const minY = bounds.y;
      const maxX = bounds.x + bounds.width;
      const maxY = bounds.y + bounds.height;

      if (type === 'move') {
        newX = Math.max(minX, Math.min(maxX - newW, initialRect.x + dx));
        newY = Math.max(minY, Math.min(maxY - newH, initialRect.y + dy));
      } else {
        if (type.includes('e')) {
          newW = Math.min(maxX - newX, Math.max(minW, initialRect.width + dx));
        } else if (type.includes('w')) {
          const clampedX = Math.max(
            minX,
            Math.min(initialRect.x + initialRect.width - minW, initialRect.x + dx)
          );
          newW = initialRect.width + (initialRect.x - clampedX);
          newX = clampedX;
        }

        if (type.includes('s')) {
          newH = Math.min(maxY - newY, Math.max(minH, initialRect.height + dy));
        } else if (type.includes('n')) {
          const clampedY = Math.max(
            minY,
            Math.min(initialRect.y + initialRect.height - minH, initialRect.y + dy)
          );
          newH = initialRect.height + (initialRect.y - clampedY);
          newY = clampedY;
        }
      }

      setRect({
        x: Math.round(newX),
        y: Math.round(newY),
        width: Math.round(newW),
        height: Math.round(newH),
      });
    };

    const handlePointerUp = () => {
      dragActionRef.current = null;
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
  };

  const applyPreset = (w: number, h: number) => {
    const bounds = getChartWorkspaceBounds();
    const targetW = Math.min(w, bounds.width);
    const targetH = Math.min(h, bounds.height);
    const x = bounds.x + Math.max(0, Math.round((bounds.width - targetW) / 2));
    const y = bounds.y + Math.max(0, Math.round((bounds.height - targetH) / 2));
    setRect({ x, y, width: targetW, height: targetH });
  };

  const applyMaxWorkspace = () => {
    const bounds = getChartWorkspaceBounds();
    setRect({ x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height });
  };

  const isVisible = isSelecting || isRecordingLocked;
  if (!isVisible || typeof document === 'undefined') return null;

  if (isRecordingLocked && !isSelecting) {
    const activeRect = lockedRect ?? rect;
    return createPortal(
      <div className="fixed inset-0 pointer-events-none z-[99998] select-none overflow-hidden">
        <div
          data-testid="locked-custom-region-border"
          style={{
            position: 'absolute',
            left: activeRect.x,
            top: activeRect.y,
            width: activeRect.width,
            height: activeRect.height,
          }}
          className="border-2 border-status-error/80 shadow-lg pointer-events-none"
        >
          <div
            className={`absolute px-2 py-0.5 rounded bg-surface-elevated/95 border border-status-error/80 text-[10px] font-mono font-bold text-status-error shadow-md pointer-events-none ${
              activeRect.y < 35 ? 'top-2 left-2' : '-top-7 left-0'
            }`}
          >
            REC: {activeRect.width} × {activeRect.height} px
          </div>
        </div>
      </div>,
      document.body
    );
  }

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Custom Region Selection"
      className="fixed inset-0 z-[99999] select-none overflow-hidden"
    >
      <svg className="absolute inset-0 w-full h-full pointer-events-none">
        <defs>
          <mask id="v2-custom-cutout-mask">
            <rect width="100%" height="100%" fill="white" />
            <rect x={rect.x} y={rect.y} width={rect.width} height={rect.height} fill="black" />
          </mask>
        </defs>
        <rect
          width="100%"
          height="100%"
          fill="rgba(0, 0, 0, 0.45)"
          mask="url(#v2-custom-cutout-mask)"
        />
      </svg>

      <div
        style={{
          position: 'absolute',
          left: rect.x,
          top: rect.y,
          width: rect.width,
          height: rect.height,
        }}
        className="border-2 border-accent shadow-2xl z-[100000]"
      >
        <div
          onPointerDown={(e) => handlePointerDown(e, 'move')}
          className="absolute inset-0 cursor-move flex items-center justify-center group"
        >
          <div className="opacity-0 group-hover:opacity-100 transition-opacity px-3 py-1 rounded bg-surface-elevated/95 border border-border-def text-[10px] font-semibold text-txt-muted shadow-lg pointer-events-none">
            Drag to Move Region
          </div>
        </div>

        <div
          className={`absolute px-2 py-0.5 rounded bg-surface-elevated/95 border border-accent text-[10px] font-mono font-bold text-accent shadow-md pointer-events-none z-10 ${
            rect.y < 35 ? 'top-2 left-2' : '-top-7 left-0'
          }`}
        >
          {rect.width} × {rect.height} px
        </div>

        {/* 8 Resize Handles */}
        <div
          onPointerDown={(e) => handlePointerDown(e, 'nw')}
          className="absolute -top-2 -left-2 w-4 h-4 bg-accent border-2 border-border-focus rounded-xs cursor-nwse-resize shadow-lg z-20"
        />
        <div
          onPointerDown={(e) => handlePointerDown(e, 'ne')}
          className="absolute -top-2 -right-2 w-4 h-4 bg-accent border-2 border-border-focus rounded-xs cursor-nesw-resize shadow-lg z-20"
        />
        <div
          onPointerDown={(e) => handlePointerDown(e, 'sw')}
          className="absolute -bottom-2 -left-2 w-4 h-4 bg-accent border-2 border-border-focus rounded-xs cursor-nesw-resize shadow-lg z-20"
        />
        <div
          onPointerDown={(e) => handlePointerDown(e, 'se')}
          className="absolute -bottom-2 -right-2 w-4 h-4 bg-accent border-2 border-border-focus rounded-xs cursor-nwse-resize shadow-lg z-20"
        />
        <div
          onPointerDown={(e) => handlePointerDown(e, 'n')}
          className="absolute -top-1.5 left-1/2 -translate-x-1/2 w-8 h-2.5 bg-accent border border-border-focus rounded-full cursor-ns-resize z-20"
        />
        <div
          onPointerDown={(e) => handlePointerDown(e, 's')}
          className="absolute -bottom-1.5 left-1/2 -translate-x-1/2 w-8 h-2.5 bg-accent border border-border-focus rounded-full cursor-ns-resize z-20"
        />
        <div
          onPointerDown={(e) => handlePointerDown(e, 'w')}
          className="absolute top-1/2 -translate-y-1/2 -left-1.5 w-2.5 h-8 bg-accent border border-border-focus rounded-full cursor-ew-resize z-20"
        />
        <div
          onPointerDown={(e) => handlePointerDown(e, 'e')}
          className="absolute top-1/2 -translate-y-1/2 -right-1.5 w-2.5 h-8 bg-accent border border-border-focus rounded-full cursor-ew-resize z-20"
        />
      </div>

      {/* Floating Footer Controls */}
      <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[100001] bg-surface-elevated/95 border border-border-def rounded-2xl flex items-center justify-between gap-6 px-6 py-2.5 backdrop-blur-md text-xs shadow-2xl pointer-events-auto">
        <div className="flex items-center gap-2">
          <span className="text-[11px] font-bold text-txt-muted uppercase tracking-wider">
            Custom:
          </span>
          <span className="font-mono text-xs font-bold text-accent px-2 py-0.5 bg-surface rounded border border-border-sub">
            {rect.width} × {rect.height} px
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <span className="text-[10px] font-bold text-txt-muted uppercase mr-1">Presets:</span>
          <button
            type="button"
            onClick={applyMaxWorkspace}
            className="flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-bold text-accent hover:bg-accent-muted border border-accent/40 transition-colors cursor-pointer"
            title="Expand to Full Workspace"
          >
            <Maximize2 className="w-3 h-3" />
            <span>Full Workspace</span>
          </button>
          <button
            type="button"
            onClick={() => applyPreset(1920, 1080)}
            className="px-2 py-1 rounded-md text-[11px] font-semibold text-txt-muted hover:text-txt-primary hover:bg-surface border border-border-sub transition-colors cursor-pointer"
          >
            1080p
          </button>
          <button
            type="button"
            onClick={() => applyPreset(1280, 720)}
            className="px-2 py-1 rounded-md text-[11px] font-semibold text-txt-muted hover:text-txt-primary hover:bg-surface border border-border-sub transition-colors cursor-pointer"
          >
            720p
          </button>
          <button
            type="button"
            onClick={() => applyPreset(800, 800)}
            className="px-2 py-1 rounded-md text-[11px] font-semibold text-txt-muted hover:text-txt-primary hover:bg-surface border border-border-sub transition-colors cursor-pointer"
          >
            1:1
          </button>
          <button
            type="button"
            title="Reset to center"
            onClick={() => applyPreset(960, 540)}
            className="p-1 rounded text-txt-muted hover:text-txt-primary hover:bg-surface border border-border-sub transition-colors cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onCancel}
            title="Escape to cancel"
            className="px-3 py-1.5 rounded-lg text-xs font-semibold text-txt-muted hover:text-txt-primary hover:bg-surface border border-border-sub transition-colors cursor-pointer"
          >
            Cancel (Esc)
          </button>
          <button
            type="button"
            onClick={() => onStartRecording(rect)}
            className="flex items-center gap-1.5 px-4 py-1.5 bg-status-error hover:bg-status-error/90 text-white rounded-lg text-xs font-bold shadow-lg shadow-status-error/20 transition-all cursor-pointer"
          >
            <Play className="w-3.5 h-3.5 fill-current" />
            <span>Start Recording</span>
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
};
