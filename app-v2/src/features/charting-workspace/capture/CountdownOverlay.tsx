import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

interface CountdownOverlayProps {
  isOpen: boolean;
  seconds: number;
  onComplete: () => void;
  onCancel: () => void;
}

export const CountdownOverlay: React.FC<CountdownOverlayProps> = ({
  isOpen,
  seconds,
  onComplete,
  onCancel,
}) => {
  const [currentCount, setCurrentCount] = useState<number>(seconds);
  const hasTriggeredRef = useRef(false);

  useEffect(() => {
    if (!isOpen) return;
    hasTriggeredRef.current = false;
    setCurrentCount(seconds);

    const interval = setInterval(() => {
      setCurrentCount((prev) => {
        if (prev <= 1) {
          clearInterval(interval);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        clearInterval(interval);
        onCancel();
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      clearInterval(interval);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [isOpen, seconds, onCancel]);

  useEffect(() => {
    if (!isOpen) return;
    if (currentCount <= 0 && !hasTriggeredRef.current) {
      hasTriggeredRef.current = true;
      onComplete();
    }
  }, [isOpen, currentCount, onComplete]);

  if (!isOpen || currentCount <= 0 || typeof document === 'undefined') {
    return null;
  }

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Recording Countdown"
      className="fixed inset-0 z-[99999] flex flex-col items-center justify-center backdrop-blur-xs select-none"
    >
      <div className="relative flex items-center justify-center">
        <div className="w-32 h-32 rounded-full border-4 border-accent/40 animate-ping absolute" />
        <div className="w-28 h-28 rounded-full bg-surface-elevated/95 border-2 border-accent shadow-2xl backdrop-blur-md flex items-center justify-center text-5xl font-black text-accent font-mono">
          {currentCount}
        </div>
      </div>

      <div className="mt-6 text-sm font-bold text-txt-primary tracking-wide uppercase">
        Recording starting...
      </div>

      <button
        type="button"
        onClick={onCancel}
        title="Escape to cancel"
        className="mt-4 px-3 py-1 rounded-full text-xs font-semibold text-txt-muted hover:text-txt-primary hover:bg-surface-elevated border border-border-sub hover:border-border-def transition-colors cursor-pointer"
      >
        Cancel (Esc)
      </button>
    </div>,
    document.body
  );
};
