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

export const Tooltip: React.FC<TooltipProps> = ({
  content,
  text,
  children,
  position = 'top',
  delay = 200,
  className = '',
}) => {
  const tooltipContent = content ?? text;
  const [isVisible, setIsVisible] = useState(false);
  const [placement, setPlacement] = useState<'top' | 'bottom' | 'left' | 'right'>(position);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);
  const [arrowOffset, setArrowOffset] = useState<number>(10);

  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const updatePosition = useCallback(() => {
    if (!triggerRef.current) return;
    const triggerRect = triggerRef.current.getBoundingClientRect();
    const tooltipEl = tooltipRef.current;
    const ttWidth = tooltipEl ? tooltipEl.offsetWidth : 180;
    const ttHeight = tooltipEl ? tooltipEl.offsetHeight : 32;

    let targetTop = 0;
    let targetLeft = 0;
    let pos = position;

    // Check viewport space for vertical placement flip
    if (pos === 'top' && triggerRect.top - ttHeight - 8 < 8) {
      pos = 'bottom';
    } else if (pos === 'bottom' && triggerRect.bottom + ttHeight + 8 > window.innerHeight - 8) {
      pos = 'top';
    } else if (pos === 'left' && triggerRect.left - ttWidth - 8 < 8) {
      pos = 'right';
    } else if (pos === 'right' && triggerRect.right + ttWidth + 8 > window.innerWidth - 8) {
      pos = 'left';
    }

    if (pos === 'top') {
      targetTop = triggerRect.top - ttHeight - 7;
      targetLeft = triggerRect.left + triggerRect.width / 2 - ttWidth / 2;
    } else if (pos === 'bottom') {
      targetTop = triggerRect.bottom + 7;
      targetLeft = triggerRect.left + triggerRect.width / 2 - ttWidth / 2;
    } else if (pos === 'left') {
      targetTop = triggerRect.top + triggerRect.height / 2 - ttHeight / 2;
      targetLeft = triggerRect.left - ttWidth - 7;
    } else if (pos === 'right') {
      targetTop = triggerRect.top + triggerRect.height / 2 - ttHeight / 2;
      targetLeft = triggerRect.right + 7;
    }

    // Keep horizontally and vertically within window bounds
    const clampedLeft = Math.max(8, Math.min(window.innerWidth - ttWidth - 8, targetLeft));
    const clampedTop = Math.max(8, Math.min(window.innerHeight - ttHeight - 8, targetTop));

    // Calculate arrow indicator offset relative to trigger center
    const triggerCenterX = triggerRect.left + triggerRect.width / 2;
    const arrowX = Math.max(10, Math.min(ttWidth - 14, triggerCenterX - clampedLeft));

    const triggerCenterY = triggerRect.top + triggerRect.height / 2;
    const arrowY = Math.max(8, Math.min(ttHeight - 12, triggerCenterY - clampedTop));

    setPlacement(pos);
    setCoords({ top: clampedTop, left: clampedLeft });
    setArrowOffset(pos === 'top' || pos === 'bottom' ? arrowX : arrowY);
  }, [position]);

  const handleMouseEnter = () => {
    if (!tooltipContent) return;
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      setIsVisible(true);
    }, delay);
  };

  const handleMouseLeave = () => {
    if (timerRef.current) clearTimeout(timerRef.current);
    setIsVisible(false);
    setCoords(null);
  };

  useLayoutEffect(() => {
    if (isVisible) {
      updatePosition();
      const handleScrollOrResize = () => {
        setIsVisible(false);
        setCoords(null);
      };
      window.addEventListener('scroll', handleScrollOrResize, true);
      window.addEventListener('resize', handleScrollOrResize);
      return () => {
        window.removeEventListener('scroll', handleScrollOrResize, true);
        window.removeEventListener('resize', handleScrollOrResize);
      };
    }
  }, [isVisible, updatePosition]);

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
      onFocus={handleMouseEnter}
      onBlur={handleMouseLeave}
      className={`inline-flex items-center cursor-help ${className}`}
    >
      {children}
      {isVisible && typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={tooltipRef}
            style={{
              top: `${coords?.top ?? 0}px`,
              left: `${coords?.left ?? 0}px`,
              visibility: coords ? 'visible' : 'hidden',
            }}
            className="fixed z-[9999] pointer-events-none px-3 py-1.5 max-w-[280px] rounded-lg bg-surface-elevated border border-border-def text-txt-primary text-[11px] font-normal leading-relaxed shadow-xl shadow-black/15 backdrop-blur-md select-none animate-in fade-in zoom-in-95 duration-100"
            role="tooltip"
          >
            {tooltipContent}
            {/* Arrow caret indicator */}
            {placement === 'top' && (
              <div
                style={{ left: `${arrowOffset}px` }}
                className="absolute -bottom-1 -translate-x-1/2 w-2 h-2 rotate-45 bg-surface-elevated border-r border-b border-border-def"
              />
            )}
            {placement === 'bottom' && (
              <div
                style={{ left: `${arrowOffset}px` }}
                className="absolute -top-1 -translate-x-1/2 w-2 h-2 rotate-45 bg-surface-elevated border-l border-t border-border-def"
              />
            )}
            {placement === 'left' && (
              <div
                style={{ top: `${arrowOffset}px` }}
                className="absolute -right-1 -translate-y-1/2 w-2 h-2 rotate-45 bg-surface-elevated border-r border-t border-border-def"
              />
            )}
            {placement === 'right' && (
              <div
                style={{ top: `${arrowOffset}px` }}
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
      const placement: 'top' | 'bottom' = rect.top - estH - 10 < 8 ? 'bottom' : 'top';
      const rawTop = placement === 'top' ? rect.top - estH - 7 : rect.bottom + 7;
      const rawLeft = rect.left + rect.width / 2 - estW / 2;

      const clampedLeft = Math.max(8, Math.min(window.innerWidth - estW - 8, rawLeft));
      const clampedTop = Math.max(8, Math.min(window.innerHeight - estH - 8, rawTop));
      const arrowOffset = Math.max(10, Math.min(estW - 14, rect.left + rect.width / 2 - clampedLeft));

      setActive({ text, placement, top: clampedTop, left: clampedLeft, arrowOffset });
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

  useEffect(() => {
    if (!active || !targetElRef.current || !tooltipRef.current) return;
    const rect = targetElRef.current.getBoundingClientRect();
    const ttW = tooltipRef.current.offsetWidth;
    const ttH = tooltipRef.current.offsetHeight;
    const placement: 'top' | 'bottom' = rect.top - ttH - 10 < 8 ? 'bottom' : 'top';
    const rawTop = placement === 'top' ? rect.top - ttH - 7 : rect.bottom + 7;
    const rawLeft = rect.left + rect.width / 2 - ttW / 2;
    const clampedLeft = Math.max(8, Math.min(window.innerWidth - ttW - 8, rawLeft));
    const clampedTop = Math.max(8, Math.min(window.innerHeight - ttH - 8, rawTop));
    const arrowOffset = Math.max(10, Math.min(ttW - 14, rect.left + rect.width / 2 - clampedLeft));

    if (
      Math.abs(active.top - clampedTop) > 1 ||
      Math.abs(active.left - clampedLeft) > 1 ||
      active.placement !== placement
    ) {
      setActive((prev) =>
        prev ? { ...prev, placement, top: clampedTop, left: clampedLeft, arrowOffset } : null
      );
    }
  }, [active]);

  if (!active || typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={tooltipRef}
      style={{ top: `${active.top}px`, left: `${active.left}px` }}
      className="fixed z-[9999] pointer-events-none px-3 py-1.5 max-w-[280px] rounded-lg bg-surface-elevated border border-border-def text-txt-primary text-[11px] font-normal leading-relaxed shadow-xl shadow-black/15 backdrop-blur-md select-none animate-in fade-in zoom-in-95 duration-100"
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
