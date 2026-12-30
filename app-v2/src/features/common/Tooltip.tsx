import React, { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Info } from 'lucide-react';

export interface TooltipProps {
  content?: React.ReactNode;
  text?: string;
  children?: React.ReactNode;
  position?: 'top' | 'bottom' | 'left' | 'right';
  delay?: number;
  className?: string;
}

interface TooltipCoords {
  top: number;
  left: number;
  placement: 'top' | 'bottom' | 'left' | 'right';
  arrowOffset: number;
}

function computeTooltipCoords(
  triggerRect: DOMRect,
  ttWidth: number,
  ttHeight: number,
  preferred: 'top' | 'bottom' | 'left' | 'right'
): TooltipCoords {
  let pos = preferred;
  if (pos === 'top' && triggerRect.top - ttHeight - 8 < 8) {
    pos = 'bottom';
  } else if (pos === 'bottom' && triggerRect.bottom + ttHeight + 8 > window.innerHeight - 8) {
    pos = 'top';
  } else if (pos === 'left' && triggerRect.left - ttWidth - 8 < 8) {
    pos = 'right';
  } else if (pos === 'right' && triggerRect.right + ttWidth + 8 > window.innerWidth - 8) {
    pos = 'left';
  }

  let targetTop = 0;
  let targetLeft = 0;
  if (pos === 'top') {
    targetTop = triggerRect.top - ttHeight - 7;
    targetLeft = triggerRect.left + triggerRect.width / 2 - ttWidth / 2;
  } else if (pos === 'bottom') {
    targetTop = triggerRect.bottom + 7;
    targetLeft = triggerRect.left + triggerRect.width / 2 - ttWidth / 2;
  } else if (pos === 'left') {
    targetTop = triggerRect.top + triggerRect.height / 2 - ttHeight / 2;
    targetLeft = triggerRect.left - ttWidth - 7;
  } else {
    targetTop = triggerRect.top + triggerRect.height / 2 - ttHeight / 2;
    targetLeft = triggerRect.right + 7;
  }

  const clampedLeft = Math.max(8, Math.min(window.innerWidth - ttWidth - 8, targetLeft));
  const clampedTop = Math.max(8, Math.min(window.innerHeight - ttHeight - 8, targetTop));

  const triggerCenterX = triggerRect.left + triggerRect.width / 2;
  const arrowX = Math.max(10, Math.min(ttWidth - 14, triggerCenterX - clampedLeft));

  const triggerCenterY = triggerRect.top + triggerRect.height / 2;
  const arrowY = Math.max(8, Math.min(ttHeight - 12, triggerCenterY - clampedTop));

  return {
    top: clampedTop,
    left: clampedLeft,
    placement: pos,
    arrowOffset: pos === 'top' || pos === 'bottom' ? arrowX : arrowY,
  };
}

export const Tooltip: React.FC<TooltipProps> = ({
  content,
  text,
  children,
  position = 'top',
  delay = 200,
  className = '',
}) => {
  const tooltipContent = content ?? text;
  const [coords, setCoords] = useState<TooltipCoords | null>(null);

  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const measureAndSet = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;

    const ttEl = tooltipRef.current;
    const estTextLen = typeof tooltipContent === 'string' ? tooltipContent.length : 30;
    const ttWidth = ttEl ? ttEl.offsetWidth : Math.min(280, Math.max(100, estTextLen * 6.4 + 24));
    const ttHeight = ttEl ? ttEl.offsetHeight : 32;

    setCoords(computeTooltipCoords(rect, ttWidth, ttHeight, position));
  }, [position, tooltipContent]);

  const handleMouseEnter = () => {
    if (!tooltipContent) return;
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      measureAndSet();
    }, delay);
  };

  const handleMouseLeave = () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setCoords(null);
  };

  // Refine position with exact rendered tooltip dimensions before paint (zero slide/fly).
  useLayoutEffect(() => {
    if (!coords) return;
    const el = triggerRef.current;
    const ttEl = tooltipRef.current;
    if (!el || !ttEl) return;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      setCoords(null);
      return;
    }
    const next = computeTooltipCoords(rect, ttEl.offsetWidth, ttEl.offsetHeight, position);
    if (
      Math.abs(next.top - coords.top) > 1 ||
      Math.abs(next.left - coords.left) > 1 ||
      next.placement !== coords.placement ||
      Math.abs(next.arrowOffset - coords.arrowOffset) > 1
    ) {
      setCoords(next);
    }
  }, [coords, position]);

  useEffect(() => {
    if (!coords) return;
    const hide = () => setCoords(null);
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    return () => {
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
    };
  }, [coords]);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  if (!tooltipContent) {
    return <>{children}</>;
  }

  return (
    <span
      ref={triggerRef}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      className={`inline-flex items-center cursor-help ${className}`}
    >
      {children}
      {coords && typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={tooltipRef}
            style={{
              top: `${coords.top}px`,
              left: `${coords.left}px`,
              transition: 'none',
            }}
            className="fixed z-[9999] pointer-events-none px-3 py-1.5 max-w-[280px] rounded-lg bg-surface-elevated border border-border-def text-txt-primary text-[11px] font-normal leading-relaxed shadow-xl shadow-black/15 backdrop-blur-md select-none fx-tooltip-pop"
            role="tooltip"
          >
            {tooltipContent}
            {coords.placement === 'top' && (
              <div
                style={{ left: `${coords.arrowOffset}px` }}
                className="absolute -bottom-1 -translate-x-1/2 w-2 h-2 rotate-45 bg-surface-elevated border-r border-b border-border-def"
              />
            )}
            {coords.placement === 'bottom' && (
              <div
                style={{ left: `${coords.arrowOffset}px` }}
                className="absolute -top-1 -translate-x-1/2 w-2 h-2 rotate-45 bg-surface-elevated border-l border-t border-border-def"
              />
            )}
            {coords.placement === 'left' && (
              <div
                style={{ top: `${coords.arrowOffset}px` }}
                className="absolute -right-1 -translate-y-1/2 w-2 h-2 rotate-45 bg-surface-elevated border-r border-t border-border-def"
              />
            )}
            {coords.placement === 'right' && (
              <div
                style={{ top: `${coords.arrowOffset}px` }}
                className="absolute -left-1 -translate-y-1/2 w-2 h-2 rotate-45 bg-surface-elevated border-l border-b border-border-def"
              />
            )}
          </div>,
          document.body
        )}
    </span>
  );
};

export const InfoTooltip: React.FC<{ text: string; className?: string }> = ({
  text,
  className = '',
}) => {
  return (
    <Tooltip text={text}>
      <Info className={`w-3.5 h-3.5 text-txt-muted hover:text-txt-primary transition-colors flex-shrink-0 ${className}`} />
    </Tooltip>
  );
};

/**
 * Global delegated tooltip overlay that upgrades every native `title="..."` attribute
 * in the application to the same custom-styled portal tooltip used in Settings.
 */
export const GlobalTooltipOverlay: React.FC<{ delay?: number }> = ({ delay = 350 }) => {
  const [active, setActive] = useState<{
    text: string;
    placement: 'top' | 'bottom';
    top: number;
    left: number;
    arrowOffset: number;
  } | null>(null);

  const targetElRef = useRef<HTMLElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const restoreNativeTitle = useCallback((el: HTMLElement | null) => {
    if (!el) return;
    const saved = el.getAttribute('data-fx-tooltip');
    if (saved !== null && !el.hasAttribute('title')) {
      el.setAttribute('title', saved);
      el.removeAttribute('data-fx-tooltip');
    }
  }, []);

  const hideTooltip = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    restoreNativeTitle(targetElRef.current);
    targetElRef.current = null;
    setActive(null);
  }, [restoreNativeTitle]);

  useEffect(() => {
    if (typeof document === 'undefined') return;

    const showForElement = (el: HTMLElement, text: string) => {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;

      const estW = Math.min(280, Math.max(80, text.length * 6.5 + 24));
      const estH = 32;
      const next = computeTooltipCoords(rect, estW, estH, 'top');
      setActive({
        text,
        placement: next.placement === 'bottom' ? 'bottom' : 'top',
        top: next.top,
        left: next.left,
        arrowOffset: next.arrowOffset,
      });
    };

    const handleMouseOver = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      const el = target?.closest?.('[title], [data-fx-tooltip]') as HTMLElement | null;
      if (!el) {
        if (targetElRef.current) hideTooltip();
        return;
      }
      if (el === targetElRef.current) return;

      hideTooltip();

      const text = el.getAttribute('title') ?? el.getAttribute('data-fx-tooltip');
      if (!text || !text.trim()) return;

      if (el.hasAttribute('title')) {
        el.setAttribute('data-fx-tooltip', text);
        el.removeAttribute('title');
      }
      targetElRef.current = el;

      timerRef.current = setTimeout(() => {
        if (targetElRef.current === el && document.contains(el)) {
          showForElement(el, text);
        }
      }, delay);
    };

    const handleMouseOut = (e: MouseEvent) => {
      const current = targetElRef.current;
      if (!current) return;
      const related = e.relatedTarget as Node | null;
      if (!related || !current.contains(related)) {
        hideTooltip();
      }
    };

    document.addEventListener('mouseover', handleMouseOver, true);
    document.addEventListener('mouseout', handleMouseOut, true);
    document.addEventListener('mousedown', hideTooltip, true);
    window.addEventListener('scroll', hideTooltip, true);
    window.addEventListener('resize', hideTooltip);

    return () => {
      hideTooltip();
      document.removeEventListener('mouseover', handleMouseOver, true);
      document.removeEventListener('mouseout', handleMouseOut, true);
      document.removeEventListener('mousedown', hideTooltip, true);
      window.removeEventListener('scroll', hideTooltip, true);
      window.removeEventListener('resize', hideTooltip);
    };
  }, [delay, hideTooltip]);

  useLayoutEffect(() => {
    if (!active || !targetElRef.current || !tooltipRef.current) return;
    const rect = targetElRef.current.getBoundingClientRect();
    const ttW = tooltipRef.current.offsetWidth;
    const ttH = tooltipRef.current.offsetHeight;
    const next = computeTooltipCoords(rect, ttW, ttH, 'top');
    const placement: 'top' | 'bottom' = next.placement === 'bottom' ? 'bottom' : 'top';

    if (
      Math.abs(active.top - next.top) > 1 ||
      Math.abs(active.left - next.left) > 1 ||
      active.placement !== placement
    ) {
      setActive((prev) =>
        prev ? { ...prev, placement, top: next.top, left: next.left, arrowOffset: next.arrowOffset } : null
      );
    }
  }, [active]);

  if (!active || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={tooltipRef}
      style={{ top: `${active.top}px`, left: `${active.left}px`, transition: 'none' }}
      className="fixed z-[9999] pointer-events-none px-3 py-1.5 max-w-[280px] rounded-lg bg-surface-elevated border border-border-def text-txt-primary text-[11px] font-normal leading-relaxed shadow-xl shadow-black/15 backdrop-blur-md select-none fx-tooltip-pop"
      role="tooltip"
    >
      {active.text}
      {active.placement === 'top' && (
        <div
          style={{ left: `${active.arrowOffset}px` }}
          className="absolute -bottom-1 -translate-x-1/2 w-2 h-2 rotate-45 bg-surface-elevated border-r border-b border-border-def"
        />
      )}
      {active.placement === 'bottom' && (
        <div
          style={{ left: `${active.arrowOffset}px` }}
          className="absolute -top-1 -translate-x-1/2 w-2 h-2 rotate-45 bg-surface-elevated border-l border-t border-border-def"
        />
      )}
    </div>,
    document.body
  );
};
