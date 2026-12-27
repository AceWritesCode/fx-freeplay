import React from 'react';
import { AlertTriangle, X } from 'lucide-react';

interface WatchlistDeleteModalProps {
  symbol: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}

export const WatchlistDeleteModal: React.FC<WatchlistDeleteModalProps> = ({
  symbol,
  onCancel,
  onConfirm,
}) => {
  if (!symbol) return null;

  return (
    <div
      className="fixed top-8 inset-x-0 bottom-0 z-50 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Remove Watchlist Symbol"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm bg-modal-bg border border-border-def rounded-xl shadow-2xl p-5 flex flex-col gap-4"
      >
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-rose-500/15 text-rose-400 flex items-center justify-center shrink-0">
              <AlertTriangle className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-txt-primary">Remove Symbol</h3>
              <p className="text-[11px] text-txt-muted mt-0.5">
                Remove <span className="font-bold text-txt-primary">{symbol}</span> from the
                watchlist?
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="p-1 rounded text-txt-muted hover:text-txt-primary cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="px-3.5 py-1.5 rounded-lg border border-border-def text-xs font-semibold text-txt-secondary hover:text-txt-primary cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="px-3.5 py-1.5 rounded-lg bg-status-error text-white text-xs font-semibold cursor-pointer"
          >
            Remove
          </button>
        </div>
      </div>
    </div>
  );
};
