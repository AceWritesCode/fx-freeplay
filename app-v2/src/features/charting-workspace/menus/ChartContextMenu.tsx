import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Eraser, LineChart, RotateCcw, Settings } from 'lucide-react';

export interface ChartContextMenuProps {
  position: { x: number; y: number } | null;
  hasDrawings?: boolean;
  hasIndicators?: boolean;
  onClose: () => void;
  onResetChartView: () => void;
  onRemoveDrawings: () => void;
  onRemoveIndicators: () => void;
  onOpenSettings: () => void;
}

export const ChartContextMenu: React.FC<ChartContextMenuProps> = ({
  position,
  hasDrawings = false,
  hasIndicators = false,
  onClose,
  onResetChartView,
  onRemoveDrawings,
  onRemoveIndicators,
  onOpenSettings,
}) => {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [coords, setCoords] = useState<{ left: number; top: number }>({ left: 0, top: 0 });

  useLayoutEffect(() => {
    if (!position) return;
    const el = menuRef.current;
    const width = el?.offsetWidth || 210;
    const height = el?.offsetHeight || 190;
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, position.x));
    const top = Math.max(8, Math.min(window.innerHeight - height - 8, position.y));
    setCoords({ left, top });
  }, [position]);

  useEffect(() => {
    if (!position) return;
    const handleOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('mousedown', handleOutside, true);
    window.addEventListener('keydown', handleKey, true);
    window.addEventListener('resize', onClose);
    return () => {
      document.removeEventListener('mousedown', handleOutside, true);
      window.removeEventListener('keydown', handleKey, true);
      window.removeEventListener('resize', onClose);
    };
  }, [position, onClose]);

  if (!position) return null;

  const itemClass =
    'w-full px-2.5 py-2 rounded-lg text-xs font-medium text-txt-primary hover:bg-surface-hover flex items-center gap-2.5 transition-colors cursor-pointer text-left';
  const iconBoxClass =
    'w-6 h-6 rounded-md bg-app-bg/70 border border-border-sub flex items-center justify-center text-txt-muted shrink-0';

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label="Chart Context Menu"
      data-testid="chart-context-menu"
      style={{
        position: 'fixed',
        left: `${coords.left}px`,
        top: `${coords.top}px`,
      }}
      className="z-[9990] min-w-[205px] bg-surface border border-border-def rounded-xl shadow-2xl p-1.5 flex flex-col gap-0.5 select-none"
    >
      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onResetChartView();
          onClose();
        }}
        className={itemClass}
      >
        <span className={iconBoxClass}>
          <RotateCcw className="w-3.5 h-3.5" />
        </span>
        <span>Reset chart view</span>
      </button>

      <div className="h-px bg-border-sub my-1 mx-1" />

      <button
        type="button"
        role="menuitem"
        disabled={!hasDrawings}
        aria-disabled={!hasDrawings}
        onClick={() => {
          if (!hasDrawings) return;
          onRemoveDrawings();
          onClose();
        }}
        className={`w-full px-2.5 py-2 rounded-lg text-xs font-medium flex items-center gap-2.5 transition-colors text-left ${
          hasDrawings
            ? 'text-txt-primary hover:bg-surface-hover cursor-pointer'
            : 'text-txt-muted opacity-40 cursor-not-allowed'
        }`}
      >
        <span className={iconBoxClass}>
          <Eraser className="w-3.5 h-3.5" />
        </span>
        <span>Remove drawings</span>
      </button>

      <button
        type="button"
        role="menuitem"
        disabled={!hasIndicators}
        aria-disabled={!hasIndicators}
        onClick={() => {
          if (!hasIndicators) return;
          onRemoveIndicators();
          onClose();
        }}
        className={`w-full px-2.5 py-2 rounded-lg text-xs font-medium flex items-center gap-2.5 transition-colors text-left ${
          hasIndicators
            ? 'text-txt-primary hover:bg-surface-hover cursor-pointer'
            : 'text-txt-muted opacity-40 cursor-not-allowed'
        }`}
      >
        <span className={iconBoxClass}>
          <LineChart className="w-3.5 h-3.5" />
        </span>
        <span>Remove indicators</span>
      </button>

      <div className="h-px bg-border-sub my-1 mx-1" />

      <button
        type="button"
        role="menuitem"
        onClick={() => {
          onOpenSettings();
          onClose();
        }}
        className={itemClass}
      >
        <span className={iconBoxClass}>
          <Settings className="w-3.5 h-3.5" />
        </span>
        <span>Settings...</span>
      </button>
    </div>
  );
};
