import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Clock, X } from 'lucide-react';
import { validateStandardTimeframe } from '../state/timeframeWorkflow';

interface TimeframeSearchModalProps {
  isOpen: boolean;
  initialQuery?: string;
  onSelectTimeframe: (canonicalTimeframe: string) => void;
  onInvalidTimeframe: (rawInput: string, reason: string) => void;
  onClose: () => void;
}

const INACTIVITY_TIMEOUT_MS = 3000;

export const TimeframeSearchModal: React.FC<TimeframeSearchModalProps> = (props) => {
  if (!props.isOpen) return null;
  return <TimeframeSearchDialog {...props} />;
};

const TimeframeSearchDialog: React.FC<TimeframeSearchModalProps> = ({
  initialQuery = '',
  onSelectTimeframe,
  onInvalidTimeframe,
  onClose,
}) => {
  const [query, setQuery] = useState(initialQuery);
  const inputRef = useRef<HTMLInputElement>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const settledRef = useRef(false);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const validation = useMemo(() => {
    const trimmed = query.trim();
    if (!trimmed) return null;
    return validateStandardTimeframe(trimmed);
  }, [query]);

  const latestCallbacksRef = useRef({ onSelectTimeframe, onInvalidTimeframe, onClose, query, validation });
  latestCallbacksRef.current = { onSelectTimeframe, onInvalidTimeframe, onClose, query, validation };

  const submitAndClose = useCallback(
    () => {
      if (settledRef.current) return;
      settledRef.current = true;
      clearTimer();

      const {
        query: currentQuery,
        validation: currentValidation,
        onSelectTimeframe: selectTf,
        onInvalidTimeframe: notifyInvalid,
        onClose: closeModal,
      } = latestCallbacksRef.current;

      const trimmed = currentQuery.trim();
      closeModal();

      if (!trimmed) {
        return;
      }

      if (currentValidation?.valid && currentValidation.canonicalId) {
        selectTf(currentValidation.canonicalId);
        return;
      }

      notifyInvalid(
        trimmed,
        currentValidation?.errorMessage || `Timeframe "${trimmed}" is not valid or supported.`
      );
    },
    [clearTimer]
  );

  // Sync focus & caret at end on open
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    const len = el.value.length;
    try {
      el.setSelectionRange(len, len);
    } catch {
      /* ignore selection range failure */
    }
  }, []);

  // Reset 3s inactivity timer on every keystroke/change
  useEffect(() => {
    clearTimer();
    timerRef.current = setTimeout(() => {
      submitAndClose();
    }, INACTIVITY_TIMEOUT_MS);
    return clearTimer;
  }, [query, clearTimer, submitAndClose]);

  useEffect(() => {
    return () => {
      clearTimer();
    };
  }, [clearTimer]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      settledRef.current = true;
      clearTimer();
      onClose();
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      submitAndClose();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 backdrop-blur-[1px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          settledRef.current = true;
          clearTimer();
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Change interval"
        className="w-[320px] rounded-xl bg-modal-bg border border-border-def shadow-2xl overflow-hidden select-none"
      >
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-border-sub bg-surface">
          <div className="flex items-center gap-2">
            <Clock className="w-3.5 h-3.5 text-accent" />
            <span className="text-xs font-semibold text-txt-primary">Change interval</span>
          </div>
          <button
            type="button"
            onClick={() => {
              settledRef.current = true;
              clearTimer();
              onClose();
            }}
            className="p-1 rounded-md text-txt-muted hover:text-txt-primary hover:bg-surface-hover cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="p-4 flex flex-col gap-2.5">
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="e.g. 1, 5, 15, 30, 60, 4h, D"
            className="w-full bg-surface-elevated border border-border-def focus:border-accent text-txt-primary placeholder-txt-muted rounded-lg px-3 py-2 text-center text-lg font-semibold font-mono outline-none transition-colors"
          />

          <div className="min-h-[18px] text-center text-[11px] font-medium">
            {!query.trim() ? (
              <span className="text-txt-muted">Type any interval (e.g. 5, 10, 45m, 5h, 8h, 2D, W)</span>
            ) : validation?.valid && validation.canonicalId ? (
              <span className="text-accent font-semibold">
                → {validation.canonicalId}
                {validation.isCustom && validation.sourceTimeframe
                  ? ` (from ${validation.sourceTimeframe})`
                  : ''}
              </span>
            ) : (
              <span className="text-status-error">Invalid timeframe</span>
            )}
          </div>

          <div className="text-center text-[10px] text-txt-muted/80 pt-1 border-t border-border-sub/70">
            Enter to apply · Esc to cancel · Auto-applies or hides in 3s
          </div>
        </div>
      </div>
    </div>
  );
};
